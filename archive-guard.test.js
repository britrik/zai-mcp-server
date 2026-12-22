import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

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

test('archive guard validates its arguments', (t) => {
  const repo = createRepo(t);
  for (const args of [[], ['--bogus'], ['HEAD'], ['HEAD', 'HEAD', 'extra'], ['not-a-rev..HEAD']]) {
    const result = runGuard(repo, args);
    assert.equal(result.status, 2, `${args.join(' ')}: ${result.stderr}`);
  }
});
