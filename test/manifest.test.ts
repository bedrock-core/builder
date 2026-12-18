import assert from 'node:assert/strict';
import { cp, mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveManifest, type JsonObject } from '@bedrock-core/builder/manifest';
import { build, plan } from '../src/build.ts';
import { test } from 'node:test';
import { run, setup } from './fixtures.ts';

test('rejects legacy manifests and malformed v3 versions', async (t) => {
  const root = await setup(t);
  const manifestPath = join(root, 'packs/gameplay/manifest.json');
  const authored = JSON.parse(await readFile(manifestPath, 'utf8'));

  for (const [invalid, message] of [
    [{ ...authored, optionalDependencies: [] }, /optionalDependencies.*Omit optional packs/],
    [{ ...authored, dependencies: [{ module_name: 'parity-addon', optional: true }] }, /dependencies\[0\]\.optional.*Omit optional packs/],
    [{ ...authored, format_version: 2 }, /supported format is 3/],
    [{ ...authored, thumbnail: 'banner.png' }, /invalid manifest.thumbnail; use pack_icon.png/],
    [{ ...authored, header: { ...authored.header, version: [1, 0, 0] } }, /invalid manifest.header.version/],
    [{ ...authored, header: { ...authored.header, version: '1.0.0-01' } }, /invalid manifest.header.version/],
  ] as const) {
    await writeFile(manifestPath, JSON.stringify(invalid));
    const result = run(root, 'plan');

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, message);
  }
});

test('resolves authored profile manifests, dependencies, and artwork before compilation', async (t) => {
  const root = await setup(t, 'manifest-profiles');
  const gameplay = join(root, 'packs/gameplay');
  const manifestPath = join(gameplay, 'manifest.json');
  const base = JSON.parse(await readFile(manifestPath, 'utf8'));

  await cp(join(root, 'dependencies'), join(root, 'node_modules'), { recursive: true });
  const dependency = join(root, 'node_modules/parity-addon');

  await rename(join(dependency, 'manifest.json'), join(dependency, 'manifest.base.json'));
  await writeFile(join(dependency, 'manifest.json'), '{"extends":"./manifest.base.json"}');
  base.dependencies[1] = { module_name: '@minecraft/server' };
  base.dependencies.push({ module_name: 'parity-addon' });
  await writeFile(manifestPath, JSON.stringify(base));

  const inspection = run(root, 'plan', '--profile', 'test');

  assert.equal(inspection.status, 0, inspection.stderr);
  const planned = JSON.parse(inspection.stdout);

  assert.deepEqual(planned.packs[0].dependencies, ['resources']);
  assert.deepEqual(planned.packs[0].entries, [{ source: 'scripts/test.ts', output: 'scripts/test.js' }]);
  assert.ok(planned.manifestInputs.some((path: string) => path.endsWith('manifest.test.json')));
  assert.ok(planned.manifestInputs.some((path: string) => path.endsWith('manifest.base.json')));

  const built = run(root, 'build', '--profile', 'test');

  assert.equal(built.status, 0, built.stderr);
  const output = join(root, 'dist/gameplay');
  const exportedText = await readFile(join(output, 'manifest.json'), 'utf8');
  const manifest = JSON.parse(exportedText);

  assert.equal(manifest.header.uuid, base.header.uuid);
  assert.equal(manifest.header.name, 'pack.name');
  assert.equal(manifest.header.description, 'Selected test description');
  assert.equal(manifest.header.version, '3.2.1');
  assert.equal(manifest.modules[0].version, '3.2.1');
  assert.equal(manifest.modules[0].entry, 'scripts/test.js');
  assert.equal(manifest.namespace, undefined);
  assert.equal(manifest.$schema, undefined);
  assert.deepEqual(
    await readFile(join(root, 'dist/resources/textures/test_feature/pack_icon.png')),
    await readFile(join(gameplay, 'pack_icon.png')),
  );
  assert.deepEqual(manifest.metadata.authors, ['Fixture Author']);
  assert.equal(manifest.metadata.license, 'MIT');
  const client = JSON.parse(await readFile(join(root, 'dist/resources/manifest.json'), 'utf8'));

  assert.deepEqual(manifest.dependencies, [
    { uuid: client.header.uuid, version: client.header.version },
    { module_name: '@minecraft/server', version: '1.0.0-beta' },
    { uuid: 'af84517e-ec14-4bdb-ae3d-1448516d8494', version: '1.0.0' },
  ]);
  const bundled = await readFile(join(output, 'scripts/test.js'), 'utf8');

  assert.match(bundled, /parity_addon/);
  assert.doesNotMatch(bundled, /from ["'].*manifest\.json/);
  await assert.rejects(stat(join(output, 'manifest.test.json')), { code: 'ENOENT' });

  await writeFile(join(gameplay, 'manifest.test.json'), JSON.stringify({ extends: './manifest.json', header: { description: 'Incomplete' } }));
  const partial = run(root, 'build', '--profile', 'test');

  assert.notEqual(partial.status, 0);
  assert.match(partial.stderr, /manifest\.header/);
  assert.equal(await readFile(join(output, 'manifest.json'), 'utf8'), exportedText);

  await writeFile(join(gameplay, 'manifest.test.json'), JSON.stringify({ extends: './manifest.test.json' }));
  const cycle = run(root, 'build', '--profile', 'test');

  assert.notEqual(cycle.status, 0);
  assert.match(cycle.stderr, /Circular extends chain/);
  assert.equal(await readFile(join(output, 'manifest.json'), 'utf8'), exportedText);
});

test('copies pack icons into each linked resource pack and supports a resource-only profile', async (t) => {
  const root = await setup(t, 'manifest-profiles');
  const gameplay = join(root, 'packs/gameplay');
  const annex = join(root, 'packs/annex');
  const config = join(root, 'config.mts');
  const { project } = await import(pathToFileURL(join(root, 'project.mts')).href);
  const icon = await readFile(join(gameplay, 'pack_icon.png'));
  const uuid = 'd44601dc-a1c0-45f1-b7f0-21054efde9e1';

  await mkdir(annex);
  await writeFile(join(annex, 'manifest.json'), JSON.stringify({
    format_version: 3,
    namespace: 'annex',
    header: { name: 'Annex', description: 'Additional assets', uuid, version: '1.0.0', min_engine_version: '1.26.50' },
    modules: [{ type: 'resources', uuid: 'b3fd13bc-8ab3-4f4a-9c2c-1801e17ba838' }],
  }));
  await writeFile(join(annex, 'pack_icon.png'), icon);
  const source = join(gameplay, 'manifest.json');
  const manifest = JSON.parse(await readFile(source, 'utf8'));

  manifest.dependencies.push({ uuid, version: '1.0.0' });
  await writeFile(source, JSON.stringify(manifest));
  const pack = { input: 'packs/annex', output: 'dist/annex' };

  project.profiles.default.packs.annex = pack;
  project.profiles.assets = { packs: { annex: { ...pack, output: 'dist/annex-only' } } };
  await writeFile(config, `import { defineConfig } from '@bedrock-core/builder';\ndefineConfig(${JSON.stringify(project)});`);

  await build({ config });
  assert.deepEqual(await readFile(join(root, 'dist/resources/textures/test_feature/pack_icon.png')), icon);
  assert.deepEqual(await readFile(join(root, 'dist/annex/textures/test_feature/pack_icon.png')), icon);
  await build({ config, profile: 'assets' });
  assert.deepEqual(await readFile(join(root, 'dist/annex-only/textures/annex/pack_icon.png')), icon);
});

test('evaluates TS and JS manifests before pack resolution and keeps manifest sources out of generation', async (t) => {
  const root = await setup(t, 'manifest-profiles');
  const config = join(root, 'generator.config.mts');
  const options = { config, profile: 'preview' };

  await writeFile(config, `
    import { defineConfig } from '@bedrock-core/builder';
    import { generator } from '@bedrock-core/builder-generator';
    import { project } from './project.mts';
    const { profiles } = project;
    defineConfig({ profiles: { ...profiles, preview: { ...profiles.preview, plugins: [generator()] } } });
  `);
  const inspected = await plan(options);

  for (const file of ['manifest.preview.ts', 'manifest.test.json', 'profile-labels.ts', 'manifest.js']) {
    assert.ok(inspected.manifestInputs.some(path => path.endsWith(file)), file);
  }

  assert.deepEqual(inspected.packs[0].entries, [{ source: 'scripts/test.ts', output: 'scripts/test.js' }]);
  await build(options);
  const output = join(root, 'dist/gameplay');
  const manifest = join(output, 'manifest.json');
  const first = JSON.parse(await readFile(manifest, 'utf8'));

  assert.equal(first.header.description, 'Preview pack for trail testing');
  assert.equal(first.modules[0].entry, 'scripts/test.js');
  assert.equal(first.dependencies[0].uuid, '393fb83a-5815-4877-91ca-4240c9d1da1d');
  assert.doesNotMatch((await readdir(output)).join('\n'), /manifest\.(?:preview|test)|profile-labels/);
  await assert.rejects(stat(join(root, 'dist/resources/manifest.js')), { code: 'ENOENT' });
  assert.match(await readFile(join(output, 'scripts/test.js'), 'utf8'), /Preview pack for trail testing/);

  const gameplay = join(root, 'packs/gameplay');
  const source = join(gameplay, 'manifest.preview.ts');
  const resolved = await resolveManifest(source, { root, validate: false });

  assert.deepEqual(resolved.sources.map(file => file.slice(gameplay.length + 1)), [
    'manifest.preview.ts', 'manifest.test.json', 'manifest.json',
  ]);
  assert.ok(resolved.inputs.some(file => file.endsWith('profile-labels.ts')));
  assert.equal((resolved.manifest.header as JsonObject).description, first.header.description);

  await writeFile(join(gameplay, 'profile-labels.ts'), 'export default { preview: "Edited preview description" };');
  await build(options);
  const previous = await readFile(manifest, 'utf8');

  assert.equal(JSON.parse(previous).header.description, 'Edited preview description');
  assert.match(await readFile(join(output, 'scripts/test.js'), 'utf8'), /Edited preview description/);

  const overlay = join(gameplay, 'manifest.test.json');

  await writeFile(overlay, '{"extends":"./manifest.preview.ts"}');
  await assert.rejects(build(options), /Circular extends chain/);
  assert.equal(await readFile(manifest, 'utf8'), previous);

  await writeFile(overlay, '{"extends":"../../../outside.ts"}');
  await assert.rejects(build(options), /Manifest path must stay inside the project/);
  assert.equal(await readFile(manifest, 'utf8'), previous);
});

test('spreads imported manifest objects in TypeScript and JavaScript profiles', async (t) => {
  const root = await setup(t, 'manifest-profiles');
  const pack = join(root, 'packs/gameplay');
  const base = await readFile(join(pack, 'manifest.json'), 'utf8');

  await writeFile(join(pack, 'authored-base.ts'), [
    'import type { ManifestSource } from \'@bedrock-core/builder/manifest\';',
    'export default ' + base.trim() + ' satisfies ManifestSource;',
  ].join('\n'));
  const { project } = await import(pathToFileURL(join(root, 'project.mts')).href);

  for (const [file, source] of [
    ['manifest.spread.ts', 'import base from \'./authored-base.ts\';'],
    ['manifest.spread.js', 'import base from \'./manifest.json\' with { type: \'json\' };'],
  ]) {
    const config = join(root, file + '.config.mts');

    await writeFile(join(pack, file), [
      source, 'export default { ...base, header: { ...base.header, description: "Spread preview" } };',
    ].join('\n'));
    const profile = project.profiles.default;

    project.profiles.spread = { ...profile, packs: { ...profile.packs, gameplay: { ...profile.packs.gameplay, manifest: file } } };
    await writeFile(config, `import { defineConfig } from '@bedrock-core/builder';\ndefineConfig(${JSON.stringify(project)});`);
    await build({ config, profile: 'spread' });
    const output = JSON.parse(await readFile(join(root, 'dist/gameplay/manifest.json'), 'utf8'));

    assert.equal(output.header.uuid, JSON.parse(base).header.uuid);
    assert.equal(output.header.description, 'Spread preview');
    assert.equal(output.modules[0].entry, 'scripts/main.js');
    assert.equal(output.dependencies[1].module_name, '@minecraft/server');
  }
});

test('resolves a JSON profile through a default TS manifest and enforces a single base', async (t) => {
  const root = await setup(t, 'manifest-profiles');
  const gameplay = join(root, 'packs/gameplay');
  const base = join(gameplay, 'manifest.json');
  const baseContent = await readFile(base, 'utf8');
  const module = join(gameplay, 'manifest.ts');

  await rename(base, module);
  await writeFile(module, 'export default async () => (' + baseContent + ');');
  const config = join(root, 'release.config.mts');
  const options = { config };
  const { project } = await import(pathToFileURL(join(root, 'project.mts')).href);
  const alternate = 'release.json';
  const profile = project.profiles.default;

  project.profiles.release = { ...profile, packs: { ...profile.packs, gameplay: { ...profile.packs.gameplay, manifest: alternate } } };
  await writeFile(config, `import { defineConfig } from '@bedrock-core/builder';\ndefineConfig(${JSON.stringify(project)});`);
  await writeFile(join(gameplay, alternate), JSON.stringify({
    extends: './manifest.ts', header: { ...JSON.parse(baseContent).header, description: 'Release settings' },
    metadata: { license: 'MIT' },
  }));
  const normal = await plan(options);

  assert.ok(normal.manifestInputs.includes(module));
  await build({ ...options, profile: 'release' });
  const output = join(root, 'dist/gameplay');

  const published = JSON.parse(await readFile(join(output, 'manifest.json'), 'utf8'));

  assert.equal(published.header.description, 'Release settings');
  const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };

  assert.deepEqual(published.metadata, { license: 'MIT', generated_with: { bedrock_core: [version] } });
  await assert.rejects(stat(join(output, 'release.json')), { code: 'ENOENT' });
  await writeFile(base, baseContent);
  await assert.rejects(plan(options), /multiple base manifests/);

  await rename(base, join(gameplay, 'backup.json'));
  await writeFile(module, 'export const manifest = {};');
  await assert.rejects(plan(options), /must export default/);
});
