import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const repoRoot = path.dirname(fileURLToPath(import.meta.url));
const guard = path.join(repoRoot, 'scripts', 'check-archives.sh');

function git(repo, ...args) {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
}

function createRepo(t) {
  const repo = mkdtempSync(path.join(tmpdir(), 'archive-guard-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  git(repo, 'init', '-q');
  git(repo, 'config', 'user.email', 'archive-guard@example.invalid');
  git(repo, 'config', 'user.name', 'Archive Guard Test');
  writeFileSync(path.join(repo, 'README.md'), 'clean\n');
  git(repo, 'add', 'README.md');
  git(repo, 'commit', '-q', '-m', 'base');
  return repo;
}

function runGuard(repo, args) {
  return spawnSync('bash', [guard, ...args], { cwd: repo, encoding: 'utf8' });
}

function writePrefixedZip(repo, name, content, prefixBytes = 40000) {
  const payload = path.join(repo, 'payload.txt');
  const archive = path.join(repo, 'payload.zip');
  writeFileSync(payload, content);
  execFileSync('zip', ['-q', '-j', archive, payload], { cwd: repo });
  const prefixed = Buffer.concat([
    Buffer.alloc(prefixBytes, 0x41),
    readFileSync(archive),
  ]);
  rmSync(payload);
  rmSync(archive);
  writeFileSync(path.join(repo, name), prefixed);
  return prefixed;
}

test('archive guard accepts a clean tree and range', (t) => {
  const repo = createRepo(t);
  const head = git(repo, 'rev-parse', 'HEAD').trim();

  for (const args of [['--all'], [`${head}..${head}`], [head, head]]) {
    const result = runGuard(repo, args);
    assert.equal(result.status, 0, result.stderr);
  }
});

test('archive guard rejects every covered extension case-insensitively', (t) => {
  const repo = createRepo(t);
  const artifacts = [
    'doc.PDF',
    'archive.ZIP',
    'doc.DOCX',
    'doc.DOC',
    'sheet.XLSX',
    'sheet.XLS',
    'data.BIN',
    'data.GZ',
    'lib.JAR',
    'lib.WAR',
    'lib.EAR',
    'bundle.TGZ',
    'bundle.TAR.GZ',
    'bundle.TAR',
    'data.BZ2',
    'data.XZ',
    'packed.7Z',
    'packed.RAR',
    'slides.PPT',
    'slides.PPTX',
    'doc.ODT',
    'sheet.ODS',
    'slides.ODP',
    'book.EPUB',
    'app.APK',
    'app.AAB',
    'pkg.WHL',
    'pkg.EGG',
    'pkg.GEM',
    'pkg.DEB',
    'pkg.RPM',
    'disk.ISO',
    'disk.DMG',
    'payload.EXE',
    'library.DLL',
    'image.SVG',
    'font.WOFF2',
    'npm-shrinkwrap.json',
    'yarn.lock',
    'pnpm-lock.yaml',
  ];
  for (const name of artifacts) {
    writeFileSync(path.join(repo, name), 'not an archive\n');
  }

  const result = runGuard(repo, ['--all']);
  assert.equal(result.status, 1);
  for (const name of artifacts) {
    assert.ok(result.stderr.includes(name), `missing ${name} in:\n${result.stderr}`);
  }
});

test('archive guard rejects add-then-delete history in a range', (t) => {
  const repo = createRepo(t);
  const base = git(repo, 'rev-parse', 'HEAD').trim();
  mkdirSync(path.join(repo, 'hidden'));
  writeFileSync(path.join(repo, 'hidden', 'UPPER.PDF'), 'not an archive\n');
  git(repo, 'add', '-f', 'hidden/UPPER.PDF');
  git(repo, 'commit', '-q', '-m', 'add archive');
  git(repo, 'rm', '-q', 'hidden/UPPER.PDF');
  git(repo, 'commit', '-q', '-m', 'delete archive');
  const head = git(repo, 'rev-parse', 'HEAD').trim();

  for (const args of [[base, head], [`${base}..${head}`]]) {
    const result = runGuard(repo, args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /hidden\/UPPER\.PDF/);
  }
});

test('archive guard rejects renamed archive content in the tree and history', (t) => {
  const repo = createRepo(t);
  const base = git(repo, 'rev-parse', 'HEAD').trim();
  writeFileSync(
    path.join(repo, 'innocent.dat'),
    gzipSync(Buffer.from('synthetic archive payload\n')),
  );

  const treeResult = runGuard(repo, ['--all']);
  assert.equal(treeResult.status, 1, treeResult.stderr);
  assert.match(treeResult.stderr, /regardless of filename/);
  assert.match(treeResult.stderr, /innocent\.dat/);

  git(repo, 'add', '-f', 'innocent.dat');
  git(repo, 'commit', '-q', '-m', 'add renamed archive');
  git(repo, 'rm', '-q', 'innocent.dat');
  git(repo, 'commit', '-q', '-m', 'delete renamed archive');
  const head = git(repo, 'rev-parse', 'HEAD').trim();

  for (const args of [[base, head], [`${base}..${head}`]]) {
    const result = runGuard(repo, args);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /innocent\.dat/);
  }
});

test('archive guard rejects modified-then-restored archive content in history', (t) => {
  const repo = createRepo(t);
  const file = path.join(repo, 'innocent.dat');
  writeFileSync(file, 'clean text\n');
  git(repo, 'add', 'innocent.dat');
  git(repo, 'commit', '-q', '-m', 'track clean data');
  const base = git(repo, 'rev-parse', 'HEAD').trim();

  writeFileSync(file, gzipSync(Buffer.from('synthetic archive payload\n')));
  git(repo, 'add', 'innocent.dat');
  git(repo, 'commit', '-q', '-m', 'replace data with compressed content');
  writeFileSync(file, 'clean text\n');
  git(repo, 'add', 'innocent.dat');
  git(repo, 'commit', '-q', '-m', 'restore clean data');
  const head = git(repo, 'rev-parse', 'HEAD').trim();

  for (const args of [[base, head], [`${base}..${head}`]]) {
    const result = runGuard(repo, args);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /regardless of filename/);
    assert.match(result.stderr, /innocent\.dat/);
  }
});

test('archive guard rejects a ZIP behind a large text prefix', (t) => {
  const repo = createRepo(t);
  const base = git(repo, 'rev-parse', 'HEAD').trim();
  const prefixed = writePrefixedZip(repo, 'innocent.dat', 'prefixed archive payload\n');
  assert.ok(prefixed.length > 40000, 'fixture must include the complete prefixed archive');

  const treeResult = runGuard(repo, ['--all']);
  assert.equal(treeResult.status, 1, treeResult.stderr);
  assert.match(treeResult.stderr, /regardless of filename/);
  assert.match(treeResult.stderr, /innocent\.dat/);

  git(repo, 'add', '-f', 'innocent.dat');
  git(repo, 'commit', '-q', '-m', 'add prefixed archive');
  git(repo, 'rm', '-q', 'innocent.dat');
  git(repo, 'commit', '-q', '-m', 'delete prefixed archive');
  const head = git(repo, 'rev-parse', 'HEAD').trim();

  for (const args of [[base, head], [`${base}..${head}`]]) {
    const result = runGuard(repo, args);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /innocent\.dat/);
  }
});

test('archive guard reads large added blobs without truncating the producer', (t) => {
  const repo = createRepo(t);
  const base = git(repo, 'rev-parse', 'HEAD').trim();
  const payload = gzipSync(randomBytes(200 * 1024));
  assert.ok(payload.length > 64 * 1024, 'fixture must exceed the pipe buffer');
  writeFileSync(path.join(repo, 'large.dat'), payload);
  git(repo, 'add', '-f', 'large.dat');
  git(repo, 'commit', '-q', '-m', 'add large renamed archive');
  git(repo, 'rm', '-q', 'large.dat');
  git(repo, 'commit', '-q', '-m', 'delete large renamed archive');
  const head = git(repo, 'rev-parse', 'HEAD').trim();

  const result = runGuard(repo, [base, head]);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /large\.dat/);
});

test('archive guard rejects a large NUL-bearing binary in the tree and history', (t) => {
  const repo = createRepo(t);
  const base = git(repo, 'rev-parse', 'HEAD').trim();
  const payload = Buffer.alloc(2 * 1024 * 1024, 0x41);
  payload[0] = 0;
  writeFileSync(path.join(repo, 'opaque.dat'), payload);

  const treeResult = runGuard(repo, ['--all']);
  assert.equal(treeResult.status, 1, treeResult.stderr);
  assert.match(treeResult.stderr, /opaque\.dat/);

  git(repo, 'add', '-f', 'opaque.dat');
  git(repo, 'commit', '-q', '-m', 'add opaque binary');
  git(repo, 'rm', '-q', 'opaque.dat');
  git(repo, 'commit', '-q', '-m', 'delete opaque binary');
  const head = git(repo, 'rev-parse', 'HEAD').trim();

  const historyResult = runGuard(repo, [base, head]);
  assert.equal(historyResult.status, 1, historyResult.stderr);
  assert.match(historyResult.stderr, /opaque\.dat/);
});

test('archive guard validates its arguments', (t) => {
  const repo = createRepo(t);
  for (const args of [[], ['--bogus'], ['HEAD'], ['HEAD', 'HEAD', 'extra'], ['not-a-rev..HEAD']]) {
    const result = runGuard(repo, args);
    assert.equal(result.status, 2, `${args.join(' ')}: ${result.stderr}`);
  }
});
