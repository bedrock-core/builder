import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ReleasePackage } from './publish-release.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const directory = join(root, '.bedrock-core/release/tarballs');
const target = process.platform + '-' + process.arch;
const receipt = join(directory, 'verified.json');
const platformReceipt = join(directory, 'verified-' + target + '.json');
const packages = JSON.parse(await readFile(join(directory, 'index.json'), 'utf8')) as (ReleasePackage & { integrity: string })[];
const expected = ['builder', 'builder-generator', 'builder-validation', 'bedrock-types', 'cli'].map(name => '@bedrock-core/' + name);
const integrities: Record<string, string> = {};
const dependencies: Record<string, string> = {};
const project = await mkdtemp(join(await realpath(tmpdir()), 'builder-installed-'));

function npm(...args: string[]) {
  const cli = join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
  const windows = process.platform === 'win32';

  execFileSync(windows ? process.execPath : 'npm', windows ? [cli, ...args] : args,
    { cwd: project, windowsHide: true, stdio: 'inherit' });
}

try {
  await rm(receipt, { force: true });
  await rm(platformReceipt, { force: true });
  assert.deepEqual(packages.map(pkg => pkg.name).sort(), expected.sort());

  for (const pkg of packages) {
    assert.equal(pkg.file, pkg.name.split('/')[1] + '-' + pkg.version + '.tgz');
    const file = join(directory, pkg.file);
    const digest = 'sha512-' + createHash('sha512').update(await readFile(file)).digest('base64');

    assert.equal(digest, pkg.integrity, 'Archive changed after packing ' + pkg.name);
    dependencies[pkg.name] = 'file:' + file;
    integrities[pkg.name] = digest;
  }

  const metadata = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  const scripts = { plan: 'bc-builder plan', build: 'bc-builder build' };

  dependencies['@types/node'] = metadata.devDependencies['@types/node'];
  await writeFile(join(project, 'package.json'), JSON.stringify({ private: true, type: 'module', dependencies, scripts }));
  npm('install', '--ignore-scripts', '--no-audit', '--no-fund', '--package-lock=false');

  const imports: string[] = [];

  for (const pkg of packages) {
    const installed = join(project, 'node_modules', pkg.name);
    const manifest = JSON.parse(await readFile(join(installed, 'package.json'), 'utf8'));

    assert.equal(manifest.name, pkg.name);
    assert.equal(manifest.version, pkg.version);

    if (pkg.name.startsWith('@bedrock-core/builder')) {
      for (const [key, target] of Object.entries(manifest.exports)) {
        const name = key === '.' ? pkg.name : pkg.name + key.slice(1);

        if (typeof target === 'string') {
          assert.equal(key, './schemas/pack-manifest.schema.json');
          JSON.parse(await readFile(join(installed, target), 'utf8'));
          continue;
        }

        const entry = target as { default: string; types: string };

        assert.match(entry.default, /\.js$/);
        assert.match(entry.types, /\.d\.ts$/);
        await readFile(join(installed, entry.types));
        imports.push(`import '${name}';`);
      }
    }
  }

  const probe = imports.join('\n') + '\n';
  const options = { cwd: project, stdio: 'inherit', windowsHide: true } as const;

  await writeFile(join(project, 'exports.mjs'), probe);
  await writeFile(join(project, 'exports.mts'), probe
  + 'import { defineConfig } from \'@bedrock-core/builder\';\n'
  + 'import { generator } from \'@bedrock-core/builder-generator\';\n'
  + 'import { validation } from \'@bedrock-core/builder-validation\';\n'
  + 'defineConfig({ profiles: { default: { plugins: [generator(), validation()], packs: {} } } });\n');
  execFileSync(process.execPath, ['exports.mjs'], options);
  execFileSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '--noEmit', '--strict',
    '--noUncheckedSideEffectImports', '--module', 'nodenext', '--target', 'esnext', 'exports.mts'], options);

  const fixture = join(root, 'fixtures/acceptance');

  for (const folder of ['packs', 'shared']) {
    await cp(join(fixture, folder), join(project, folder), { recursive: true });
  }

  await writeFile(join(project, 'config.mts'), `import { defineConfig } from '@bedrock-core/builder';
import { generator } from '@bedrock-core/builder-generator';
import { validation } from '@bedrock-core/builder-validation';

defineConfig({ profiles: { default: {
  plugins: [generator(), validation({ mode: 'strict' })],
  packs: {
    logic: { input: 'packs/BP', output: 'dist/BP',
      scripts: { generatedImports: { 'generated-loot': 'generator:logic:loot_tables/drop.json' } } },
    assets: { input: 'packs/RP', output: 'dist/RP' },
    theme: { input: 'packs/theme', output: 'dist/theme' },
  },
} } });
`);
  npm('run', 'plan');
  npm('run', 'build');
  const loot = JSON.parse(await readFile(join(project, 'dist/BP/loot_tables/drop.json'), 'utf8'));

  assert.equal(loot.pools[0].entries[0].name, 'minecraft:apple');
  assert.match(await readFile(join(project, 'dist/BP/scripts/main.js'), 'utf8'), /minecraft:apple/);
  const record = JSON.stringify({ target, integrities }, null, 2) + '\n';

  await writeFile(platformReceipt, record);
  await writeFile(receipt, record);
  console.info(`Verified ${packages.length} archives and ${imports.length} JavaScript exports on ${target}`);
} finally {
  await rm(project, { recursive: true, force: true });
}
