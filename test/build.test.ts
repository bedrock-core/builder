import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { run, setup } from './fixtures.ts';

const { version: builderVersion } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };

test('discovers module configs and leaves pack metadata to the authored manifests', async (t) => {
  const root = await setup(t);
  const source = join(root, 'packs/gameplay/manifest.json');
  const manifest = JSON.parse(await readFile(source, 'utf8'));
  const pkg = { name: 'npm-name', version: '9.9.9', license: 'MIT', homepage: 'https://example.invalid' };
  const resources = join(root, 'packs/resources/manifest.json');
  const resourceManifest = JSON.parse(await readFile(resources, 'utf8'));

  manifest.metadata.generated_with = { example_tool: ['1.0.0'], bedrock_core: ['0.0.1'] };
  delete resourceManifest.metadata;
  await writeFile(source, JSON.stringify(manifest));
  await writeFile(resources, JSON.stringify(resourceManifest));
  await writeFile(join(root, 'package.json'), JSON.stringify(pkg));
  await writeFile(join(root, 'config.json'), JSON.stringify({ packs: { gameplay: 'packs/gameplay' } }));

  const rejected = run(root, 'plan', '--config', 'config.json');

  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /JavaScript or TypeScript configuration/);

  const discovered = run(root, 'build');

  assert.equal(discovered.status, 0, discovered.stderr);
  const published = JSON.parse(await readFile(join(root, 'dist/gameplay/manifest.json'), 'utf8'));

  assert.deepEqual(published.header, manifest.header);
  assert.deepEqual(published.metadata, {
    ...manifest.metadata,
    generated_with: { example_tool: ['1.0.0'], bedrock_core: ['0.0.1', builderVersion] },
  });
  assert.deepEqual(JSON.parse(await readFile(join(root, 'dist/resources/manifest.json'), 'utf8')).metadata,
    { generated_with: { bedrock_core: [builderVersion] } });
  assert.deepEqual(JSON.parse(await readFile(source, 'utf8')), manifest);

  manifest.metadata.generated_with.bedrock_core.push(builderVersion);
  await writeFile(source, JSON.stringify(manifest));
  assert.equal(run(root, 'build').status, 0);
  assert.deepEqual(JSON.parse(await readFile(join(root, 'dist/gameplay/manifest.json'), 'utf8')).metadata, manifest.metadata);

  for (const extension of ['ts', 'js', 'mts', 'mjs', 'cts', 'cjs']) {
    const file = 'alternate.' + extension;
    const sdk = extension.startsWith('c')
      ? 'const { defineConfig } = require(\'@bedrock-core/builder\');'
      : 'import { defineConfig } from \'@bedrock-core/builder\';';

    await writeFile(join(root, file), sdk + `
      defineConfig({ profiles: { default: { packs: {
        gameplay: { input: 'packs/gameplay', output: 'dist/gameplay' },
        resources: { input: 'packs/resources', output: 'dist/resources' },
      } } } });
    `);
    const planned = run(root, 'plan', '--config', file);

    assert.equal(planned.status, 0, planned.stderr);
  }

  const profile = { packs: { gameplay: { input: 'packs/gameplay', output: 'output/gameplay' } } };

  for (const [config, diagnostic] of [
    [{ packs: profile.packs, profiles: { default: profile } }, /inside each profile/],
    [{ plugins: [], profiles: { default: profile } }, /inside each profile/],
    [{ profiles: { default: { ...profile, scripts: { minify: true } } } }, /Set scripts on each pack/],
    [{ profiles: { default: { packs: { gameplay: { ...profile.packs.gameplay, scripts: { tsconfig: '' } } } } } },
      /Invalid script options for pack gameplay in profile default/],
    [{ profiles: { default: { packs: { gameplay: { input: 'packs/gameplay' } } } } }, /requires input and output/],
  ] as const) {
    await writeFile(join(root, 'invalid.mts'), `import { defineConfig } from '@bedrock-core/builder';\ndefineConfig(${JSON.stringify(config)});`);
    const invalid = run(root, 'plan', '--config', 'invalid.mts');

    assert.notEqual(invalid.status, 0);
    assert.match(invalid.stderr, diagnostic);
  }

  delete manifest.header.version;
  await writeFile(source, JSON.stringify(manifest));
  const missing = run(root, 'plan');

  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /manifest\.header\.version/);
});

test('builds a pack-scoped template and runtime hook with the same compiler', async (t) => {
  const root = await setup(t);
  const inspection = run(root, 'plan');

  assert.equal(inspection.status, 0, inspection.stderr);
  const planned = JSON.parse(inspection.stdout);

  assert.deepEqual(planned.packs.map((pack: { id: string }) => pack.id), ['gameplay', 'resources']);
  assert.deepEqual(planned.packs[0].dependencies, ['resources']);
  assert.deepEqual(planned.packs[0].entries, [{ source: 'scripts/main.ts', output: 'scripts/main.js' }]);
  assert.deepEqual(planned.packs[0].fileRules, [{ plugin: 'resource-templates', files: ['data/info.json.ts'] }]);
  assert.deepEqual(planned.packs[1].fileRules, []);
  await assert.rejects(stat(join(root, 'dist')), { code: 'ENOENT' });

  const result = run(root, 'build');

  assert.equal(result.status, 0, result.stderr);
  const pack = join(root, 'dist/gameplay');
  const output = await readFile(join(pack, 'scripts/main.js'), 'utf8');

  assert.match(output, /@minecraft\/server/);
  assert.match(output, /compiled by the runtime hook/);
  assert.match(output, /template: pack-data/);
  assert.doesNotMatch(output, /(?:from\s+|import\s*\()["'](?:virtual:template|node:path)/);
  const exported = JSON.parse(await readFile(join(pack, 'manifest.json'), 'utf8'));
  const authored = JSON.parse(await readFile(join(root, 'packs/gameplay/manifest.json'), 'utf8'));

  assert.equal(exported.format_version, 3);
  assert.equal(exported.header.uuid, authored.header.uuid);
  assert.equal(exported.modules[0].version, authored.header.version);
  assert.equal(exported.modules[0].entry, 'scripts/main.js');
  assert.equal(authored.modules[0].entry, 'scripts/main.ts');
  assert.deepEqual(await readdir(join(pack, 'scripts')), ['main.js']);
  assert.deepEqual(JSON.parse(await readFile(join(root, 'dist/resources/data/info.json'), 'utf8')), { message: 'template: pack-data' });

  await writeFile(join(root, 'shared/prefix.ts'), 'export const prefix = \'changed: \';\n');
  const rebuild = run(root, 'build', '--profile', 'release');

  assert.equal(rebuild.status, 0, rebuild.stderr);
  const updated = await readFile(join(pack, 'scripts/main.js'), 'utf8');

  assert.match(updated, /changed: pack-data/);
  assert.doesNotMatch(updated, /template: pack-data/);

  const sourceData = join(root, 'packs/resources/data/info.json');

  await mkdir(join(root, 'packs/resources/data'));
  await writeFile(sourceData, '{"message":"authored output conflict"}');
  const conflict = run(root, 'build');

  assert.notEqual(conflict.status, 0);
  assert.match(conflict.stderr, /Conflicting or unscoped published path/);
  assert.equal(await readFile(join(pack, 'scripts/main.js'), 'utf8'), updated);
  await rm(sourceData);

  await writeFile(join(root, 'packs/gameplay/scripts/main.ts'), 'import { readFile } from \'node:fs\';\nconsole.log(readFile);\n');
  const failed = run(root, 'build');

  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /Node built-in cannot run in Minecraft: node:fs/);
  assert.equal(await readFile(join(pack, 'scripts/main.js'), 'utf8'), updated);
});

test('builds from JavaScript and replaces only its own output snapshots', async (t) => {
  const root = await setup(t);

  await writeFile(join(root, 'standalone.mjs'), `
    import { defineConfig } from '@bedrock-core/builder';
    defineConfig({ profiles: { default: { packs: { gameplay: { input: 'packs/gameplay', output: 'output/gameplay' } } } } });
  `);
  await writeFile(join(root, 'packs/gameplay/scripts/main.ts'), 'export const value: number = 42;\n');
  const command = ['build', '--config', 'standalone.mjs'];
  const output = join(root, 'output');

  await mkdir(join(output, 'gameplay'), { recursive: true });
  await writeFile(join(output, 'gameplay/keep.txt'), 'existing work');
  await writeFile(join(output, 'keep.txt'), 'neighboring output');
  const refused = run(root, command[0], ...command.slice(1));

  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /without the matching pack UUID/);
  assert.equal(await readFile(join(output, 'gameplay/keep.txt'), 'utf8'), 'existing work');

  await rm(join(output, 'gameplay/keep.txt'));
  await writeFile(join(root, 'packs/gameplay/sample.txt'), 'old content');
  const first = run(root, command[0], ...command.slice(1));

  assert.equal(first.status, 0, first.stderr);
  assert.equal(await readFile(join(output, 'gameplay/sample.txt'), 'utf8'), 'old content');
  await rm(join(root, 'packs/gameplay/sample.txt'));
  const second = run(root, command[0], ...command.slice(1));

  assert.equal(second.status, 0, second.stderr);
  await assert.rejects(stat(join(output, 'gameplay/sample.txt')), { code: 'ENOENT' });
  assert.match(await readFile(join(output, 'gameplay/scripts/main.js'), 'utf8'), /42/);
  assert.equal(await readFile(join(output, 'keep.txt'), 'utf8'), 'neighboring output');
});

test('emits source maps for the selected profile', async (t) => {
  const root = await setup(t);
  const built = run(root, 'build', '--profile', 'trace');

  assert.equal(built.status, 0, built.stderr);
  const scripts = join(root, 'dist/gameplay/scripts');
  const map = JSON.parse(await readFile(join(scripts, 'main.js.map'), 'utf8'));

  assert.equal(map.version, 3);
  assert.doesNotMatch(built.stderr, /SOURCEMAP_BROKEN/);
  const sourceIndex = map.sources.findIndex((source: string) =>
    resolve(scripts, map.sourceRoot ?? '', source) === join(root, 'packs/gameplay/scripts/main.ts'));

  assert.ok(sourceIndex >= 0, JSON.stringify(map.sources));
  assert.match(map.sourcesContent[sourceIndex], /__PROFILE_LABEL__/);
  assert.match(await readFile(join(scripts, 'main.js'), 'utf8'), /sourceMappingURL=main\.js\.map/);
});
