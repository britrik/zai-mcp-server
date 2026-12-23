import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = path.dirname(fileURLToPath(import.meta.url));

function installedHonoVersions(consumerRoot) {
  const candidates = [
    path.join(consumerRoot, 'node_modules', '@hono', 'node-server', 'package.json'),
    path.join(
      consumerRoot,
      'node_modules',
      '@modelcontextprotocol',
      'sdk',
      'node_modules',
      '@hono',
      'node-server',
      'package.json',
    ),
  ];
  return candidates
    .filter((file) => existsSync(file))
    .map((file) => JSON.parse(readFileSync(file, 'utf8')).version);
}

function loadCacache() {
  const npmRoot = execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim();
  const require = createRequire(import.meta.url);
  return require(path.join(npmRoot, 'npm', 'node_modules', 'cacache'));
}

function npmCliPath() {
  const npmRoot = execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim();
  return path.join(npmRoot, 'npm', 'bin', 'npm-cli.js');
}

function registryName(name) {
  return name.startsWith('@') ? name.replace('/', '%2f') : name;
}

// Build a temporary offline npm cache from the lockfile, installed manifests,
// and the tarballs already downloaded by `npm ci`. The synthetic 2.1.13
// manifest is a negative control: without the package's direct dependency,
// npm selects it for the SDK's range and the offline install cannot succeed.
async function seedOfflineCache(cache) {
  const cacache = loadCacache();
  const sourceCache = path.join(process.env.npm_config_cache || path.join(homedir(), '.npm'), '_cacache');
  const targetCache = path.join(cache, '_cacache');
  const lock = JSON.parse(readFileSync(path.join(repoRoot, 'package-lock.json'), 'utf8'));
  const versionsByName = new Map();

  for (const [entryPath, entry] of Object.entries(lock.packages)) {
    if (!entryPath || !entry.resolved || !entry.version) continue;

    const marker = 'node_modules/';
    const name = entryPath.slice(entryPath.lastIndexOf(marker) + marker.length);
    const packageDir = path.join(repoRoot, ...entryPath.split('/'));
    // npm does not install platform-specific optional packages on other
    // targets, so their tarballs are not in the local cache. They are not
    // needed by the consumer install; required packages must still resolve.
    if (entry.optional && !existsSync(packageDir)) continue;
    let manifest = { name, version: entry.version };
    const manifestPath = path.join(packageDir, 'package.json');
    if (existsSync(manifestPath)) {
      manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    }
    manifest.name = name;
    manifest.version = entry.version;
    manifest.dist = { tarball: entry.resolved };
    if (entry.integrity) {
      manifest.dist.integrity = entry.integrity;
    }

    if (!versionsByName.has(name)) {
      versionsByName.set(name, {});
    }
    versionsByName.get(name)[entry.version] = manifest;

    const key = `make-fetch-happen:request-cache:${entry.resolved}`;
    let cached;
    try {
      cached = await cacache.get(sourceCache, key);
    } catch {
      throw new Error(`npm cache is missing ${entry.resolved}; run npm ci before this test`);
    }
    await cacache.put(targetCache, key, cached.data, { metadata: cached.metadata });
  }

  const honoVersions = versionsByName.get('@hono/node-server');
  assert.ok(honoVersions, 'the lockfile must contain @hono/node-server');
  honoVersions['2.1.13'] = {
    name: '@hono/node-server',
    version: '2.1.13',
    engines: { node: '>=20' },
    peerDependencies: { hono: '^4' },
    dist: {
      tarball: 'https://registry.npmjs.org/@hono/node-server/-/node-server-2.1.13.tgz',
    },
  };

  for (const [name, versions] of versionsByName) {
    const versionList = Object.keys(versions);
    const latest = versionList.includes('2.1.13') ? '2.1.13' : versionList[versionList.length - 1];
    const packument = {
      name,
      'dist-tags': { latest },
      versions,
    };
    const url = `https://registry.npmjs.org/${registryName(name)}`;
    await cacache.put(targetCache, `make-fetch-happen:request-cache:${url}`, JSON.stringify(packument), {
      metadata: {
        url,
        reqHeaders: { accept: 'application/json' },
        resHeaders: { 'content-type': 'application/json' },
      },
    });
  }
}

test('packed tarball preserves the Node 18-compatible Hono resolution for consumers', async (t) => {
  const work = mkdtempSync(path.join(tmpdir(), 'consumer-install-'));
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
  const [manifest] = JSON.parse(packOutput);
  const tarball = path.join(work, manifest.filename);
  const publishedManifest = JSON.parse(
    execFileSync('tar', ['-xOf', tarball, 'package/package.json'], { encoding: 'utf8' }),
  );
  assert.equal(publishedManifest.dependencies['@hono/node-server'], '^1.19.20');
  assert.equal(publishedManifest.name, 'private-model-gateway');
  assert.equal(publishedManifest.version, '2.0.0');
  assert.equal(publishedManifest.engines.node, '>=18.14.1');
  assert.equal(publishedManifest.overrides, undefined);

  const consumer = path.join(work, 'consumer');
  const npmCache = path.join(work, 'npm-cache');
  mkdirSync(consumer);
  mkdirSync(npmCache);
  writeFileSync(
    path.join(consumer, 'package.json'),
    `${JSON.stringify({ name: 'consumer-fixture', version: '1.0.0', private: true }, null, 2)}\n`,
  );
  await seedOfflineCache(npmCache);

  execFileSync(
    process.execPath,
    [
      npmCliPath(),
      'install',
      '--offline',
      '--cache', npmCache,
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--engine-strict',
      tarball,
    ],
    {
      cwd: consumer,
      encoding: 'utf8',
      env: { ...process.env, npm_config_loglevel: 'error' },
    },
  );

  const versions = installedHonoVersions(consumer);
  assert.ok(versions.length > 0, '@hono/node-server was not installed');
  assert.deepEqual(versions, ['1.19.20']);
  execFileSync(process.execPath, [
    '--input-type=module',
    '--eval',
    "const module = await import('private-model-gateway'); if (typeof module.createMCPServer !== 'function') throw new Error('missing runtime export');",
  ], {
    cwd: consumer,
    encoding: 'utf8',
    env: { ...process.env, npm_config_loglevel: 'error' },
  });
  console.log(`consumer runtime: Node ${process.versions.node}; @hono/node-server ${versions.join(', ')}`);
});
