import assert from 'node:assert/strict';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { generateTemplates } from '@bedrock-core/builder-generator';
import { run, setup } from './fixtures.ts';

test('generates ordinary JSON, async tuples, and typed-helper output using Builder rules', async (t) => {
  const root = await setup(t, 'generator');
  const gameplay = join(root, 'packs/gameplay');
  const alias = join(gameplay, 'data/alias.ts');
  const source = await readFile(alias, 'utf8');

  await writeFile(alias, source.replace('@bedrock-core/builder-generator/templates', '@bedrock-core/builder-generator'));

  const built = run(root, 'build');

  assert.equal(built.status, 0, built.stderr);
  const output = join(root, 'dist/gameplay');
  const data = (file: string) => readFile(join(output, 'data', file), 'utf8');

  assert.equal(await data('settings.json'), '{"count":7,"version":"1.0.0"}');
  assert.equal(await data('row-1.json'), '{"n":1}');
  assert.equal(await data('row-2.json'), '{"n":2}');
  assert.equal(await data('repeat.json'), '{"n":2}');
  assert.equal(await data('loose.json'), '["free data",null,2]');
  assert.equal(await data('alias.json'), '{"example":true}');
  assert.ok(JSON.parse(built.stdout).artifacts.some((artifact: { path: string; category?: string }) =>
    artifact.path === 'gameplay/data/row-1.json' && artifact.category === 'custom'));
  assert.match(await readFile(join(output, 'scripts/main.js'), 'utf8'), /count.*7/);
  assert.match(await data('unused-helper.ts'), /unused/);
  assert.equal((await readFile(join(gameplay, 'data/settings.json'), 'utf8')).trim(), '{"authored":true}');

  for (const omitted of ['data/settings.ts', 'data/helper.ts', 'data/unused-helper.json', 'scripts/unused.ts']) {
    await assert.rejects(stat(join(output, omitted)), { code: 'ENOENT' });
  }

  const config = join(root, 'config.mts');
  const contents = await readFile(config, 'utf8');

  await writeFile(join(root, 'external.ts'), 'export default { external: true };');
  await writeFile(config, contents.replace('generator()', 'generator({ include: "external.ts" })'));
  const outside = run(root, 'build');

  assert.notEqual(outside.status, 0);
  assert.match(outside.stderr, /sources must be inside configured packs/);
  assert.equal(await data('settings.json'), '{"count":7,"version":"1.0.0"}');
});

test('bridges private build artifacts to generator output IDs and runtime imports', async (t) => {
  const root = await setup(t, 'generated-imports');
  const built = run(root, 'build');

  assert.equal(built.status, 0, built.stderr);
  const output = join(root, 'dist/gameplay');
  const settings = join(output, 'data/settings.json');

  assert.equal(await readFile(settings, 'utf8'), '{"value":8}');
  assert.match(await readFile(join(output, 'scripts/main.js'), 'utf8'), /value.*8/);
  await assert.rejects(stat(join(output, 'data/input.txt')), { code: 'ENOENT' });

  const config = join(root, 'config.mts');
  const contents = await readFile(config, 'utf8');

  await writeFile(config, contents.replace('generator:gameplay:data/settings.json', 'missing-output'));
  const missing = run(root, 'build');

  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /Missing generated artifact missing-output/);
  assert.equal(await readFile(settings, 'utf8'), '{"value":8}');
});

test('generates the items, recipes and RP atlas of a linked addon', async (t) => {
  const root = await setup(t, 'generator-addon');
  const result = run(root, 'build');

  assert.equal(result.status, 0, result.stderr);
  const json = async (path: string) => JSON.parse(await readFile(join(root, 'dist', path), 'utf8'));
  const manifest = await json('BP/manifest.json');
  const resource = await json('RP/manifest.json');

  assert.equal(manifest.header.name, 'Workshop Markers');
  assert.equal(manifest.header.version, '1.2.0');
  assert.deepEqual(manifest.modules.map(({ type }: { type: string }) => type), ['data']);
  await assert.rejects(stat(join(root, 'dist/BP/scripts')), { code: 'ENOENT' });
  assert.deepEqual(manifest.dependencies, [{ uuid: resource.header.uuid, version: '1.2.0' }]);
  const atlas = await json('RP/textures/item_texture.json');

  for (const [name, material] of [['oak', 'oak_planks'], ['copper', 'copper_ingot']]) {
    const item = (await json('BP/items/workshop/marker_' + name + '.item.json'))['minecraft:item'];
    const recipe = (await json('BP/recipes/workshop/marker_' + name + '.recipe.json'))['minecraft:recipe_shapeless'];

    assert.equal(item.description.identifier, 'fixture_workshop:marker_' + name);
    assert.ok(atlas.texture_data[item.components['minecraft:icon'].textures.default]);
    assert.equal(recipe.result.item, item.description.identifier);
    assert.equal(recipe.ingredients[0].item, 'minecraft:' + material);
  }
});

test('standalone generator validates every output before publishing any file', async (t) => {
  const root = await setup(t, 'generator');
  const folder = join(root, 'packs/gameplay/data');

  await writeFile(join(folder, 'standalone.ts'), 'export default defineMany(x => x, x => ({ item: x }), [\'one\', \'two\']);');
  await assert.rejects(generateTemplates({
    root, files: ['packs/gameplay/data/standalone.ts'],
    validate(document) {
      if (document.path.endsWith('two.json')) {
        throw new Error('Second document invalid');
      }
    },
  }), /Second document invalid/);
  await assert.rejects(stat(join(folder, 'one.json')), { code: 'ENOENT' });
  const output = await generateTemplates({ root, files: ['packs/gameplay/data/standalone.ts'] });

  assert.equal(output.documents.length, 2);
  assert.equal(await readFile(join(folder, 'two.json'), 'utf8'), '{"item":"two"}');
});
