import assert from 'node:assert/strict';
import { cp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { run, setup } from './fixtures.ts';

test('builds localized guide navigation and keeps its sources private', async (t) => {
  const root = await setup(t, 'guides');
  const config = join(root, 'config.mts');
  const project = (await import(pathToFileURL(config).href)).default;

  project.plugins[0].packs = ['gameplay', 'resources'];
  await writeFile(config, 'export default ' + JSON.stringify(project));
  const planned = run(root, 'plan');

  assert.equal(planned.status, 0, planned.stderr);
  assert.match(planned.stderr, /Plugin "guides" skipped incompatible pack "resources"/);
  const packs = JSON.parse(planned.stdout).packs as { id: string; fileRules: { plugin: string }[] }[];

  assert.deepEqual(packs.map(pack => [pack.id, pack.fileRules.map(rule => rule.plugin)]), [
    ['gameplay', ['guides']],
    ['resources', ['ui', 'i18n']],
  ]);
  const build = () => run(root, 'build');
  const read = (file: string) => readFile(join(root, 'dist', file), 'utf8');
  const rp = join(root, 'packs/RP/manifest.json');
  const manifest = JSON.parse(await readFile(rp, 'utf8'));

  manifest.namespace = 'trail_ui';
  await writeFile(rp, JSON.stringify(manifest));
  const first = build();

  assert.equal(first.status, 0, first.stderr);
  const screens = JSON.parse(await read('resources/ui/_ui_defs.json')).ui_defs as string[];

  assert.ok(screens.includes('ui/core-ui/screens/trail_ui/guide_home.json'));
  assert.ok(screens.includes('ui/core-ui/screens/trail_ui/guide_trail_first_steps.json'));
  const home = await read('resources/ui/core-ui/screens/trail_ui/guide_home.json');

  assert.match(home, /trail_ui\.core\.guides\.adm\.tip/);
  assert.match(home, /trail\.guides\.trail\.first_steps\.b1/);
  assert.match(await read('resources/texts/es_ES.lang'), /Primeros pasos/);
  assert.match(await read('resources/texts/en_US.lang'), /trail_ui\.core\.guides\.adm\.tip=.*Tip/);
  assert.match(await read('gameplay/scripts/main.js'), /trail_ui:guide_home/);
  assert.match(await read('.bedrock-core/generated/guides/gameplay.d.ts'), /@bedrock-core\/generated\/guides\/gameplay/);
  assert.ok(!(await readdir(join(root, 'dist/gameplay'))).includes('guides'));
  const warm = build();

  assert.equal(warm.status, 0, warm.stderr);
  assert.ok(JSON.parse(warm.stdout).compilations.some((job: { id: string; status: string }) =>
    job.id.startsWith('guide:') && job.status === 'cached'));
});

test('builds Guides content independently and rolls back a failed locale or link', async (t) => {
  const root = await setup(t, 'guides');
  const config = join(root, 'config.mts');
  const project = (await import(pathToFileURL(config).href)).default;

  project.plugins[0].options = { compileScreens: false, strictLocales: true, manifestPath: 'data/guide.json' };
  await writeFile(config, 'export default ' + JSON.stringify(project));
  await writeFile(join(root, 'packs/BP/scripts/main.ts'), 'export { default } from \'@bedrock-core/generated/guides/gameplay\';');
  const ready = run(root, 'build');

  assert.equal(ready.status, 0, ready.stderr);
  const saved = await readFile(join(root, 'dist/gameplay/data/guide.json'), 'utf8');
  const guide = JSON.parse(saved);

  assert.equal(guide.home, 'trail/first-steps');
  assert.deepEqual(guide.locales, ['en_US', 'es_ES']);
  assert.equal(guide.screens, undefined);
  const addedPage = join(root, 'packs/BP/guides/en_US/trail/secret.md');

  await writeFile(addedPage, '---\ntitle: Secret trail\naccess: op\n---\n# Secret trail\n');
  await writeFile(join(root, 'packs/BP/guides/es_ES/trail/secret.md'), '---\ntitle: Ruta secreta\naccess: op\n---\n# Ruta secreta\n');
  const expanded = run(root, 'build');

  assert.equal(expanded.status, 0, expanded.stderr);
  const updated = JSON.parse(await readFile(join(root, 'dist/gameplay/data/guide.json'), 'utf8'));

  assert.equal(updated.pages['trail/secret'].a, 'op');
  assert.ok(JSON.parse(expanded.stdout).compilations.some((job: { id: string; status: string }) =>
    job.id === 'guide:gameplay:en_US/trail/first-steps' && job.status === 'cached'));
  await rm(addedPage);
  await rm(join(root, 'packs/BP/guides/es_ES/trail/secret.md'));
  assert.equal(run(root, 'build').status, 0);
  const category = join(root, 'packs/BP/guides/es_ES/trail');
  const spanish = join(category, 'first-steps.mdx');
  const translation = await readFile(spanish, 'utf8');

  await rm(spanish);
  const failure = run(root, 'build');

  assert.notEqual(failure.status, 0);
  assert.match(failure.stderr, /untranslated keys/);
  await writeFile(spanish, translation);
  const english = join(root, 'packs/BP/guides/en_US/trail/first-steps.mdx');

  await writeFile(english, await readFile(english, 'utf8') + '\n[Missing page](./missing-page)\n');
  const broken = run(root, 'build');

  assert.notEqual(broken.status, 0);
  assert.match(broken.stderr, /missing-page/);
  assert.equal(await readFile(join(root, 'dist/gameplay/data/guide.json'), 'utf8'), saved);
});

test('loads the installed validation plugin from TypeScript in a config import', async (t) => {
  const root = await setup(t, 'validation');
  const consumer = join(root, 'plugins');
  const installed = join(consumer, 'node_modules/@bedrock-core/builder-validation');
  const source = import.meta.resolve('@bedrock-core/builder-validation');
  const workspace = fileURLToPath(new URL('../', source));

  await mkdir(installed, { recursive: true });
  await cp(join(workspace, 'src'), join(installed, 'src'), { recursive: true });
  await cp(join(workspace, 'package.json'), join(installed, 'package.json'));
  await symlink(fileURLToPath(new URL('../../../node_modules/', source)), join(installed, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  await writeFile(join(consumer, 'installed.mts'), 'export { validation } from \'@bedrock-core/builder-validation\';');
  const config = join(root, 'config.mts');

  await writeFile(config, (await readFile(config, 'utf8')).replace('\'@bedrock-core/builder-validation\'', '\'./plugins/installed.mts\''));
  const result = run(root, 'build');

  assert.equal(result.status, 0, result.stderr);
  assert.match(await readFile(join(root, 'dist/gameplay/loot_tables/ranger_supplies.json'), 'utf8'), /compass/);
});

test('validates generated and authored content before publication and honors warn and skip', async (t) => {
  const root = await setup(t, 'validation');
  const output = join(root, 'dist/gameplay/loot_tables/ranger_supplies.json');
  const source = join(root, 'packs/BP/loot_tables/ranger_supplies.ts');
  const first = run(root, 'build');

  assert.equal(first.status, 0, first.stderr);
  const before = await readFile(output, 'utf8');

  await writeFile(source, 'export default { pools: [{ rolls: "wrong", entries: [] }] };');
  await mkdir(join(root, 'packs/BP/loot_tables/nested'));
  await writeFile(join(root, 'packs/BP/loot_tables/nested/bad.json'), '{ "pools": [{ "rolls": false, "entries": [] }] }');
  const failed = run(root, 'build');

  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /ranger_supplies\.json\/pools\/0\/rolls/);
  assert.match(failed.stderr, /nested\/bad\.json\/pools\/0\/rolls/);
  assert.equal(await readFile(output, 'utf8'), before);
  const config = join(root, 'config.mts');
  const original = await readFile(config, 'utf8');

  for (const mode of ['warn', 'skip']) {
    await writeFile(config, original.replace('\'strict\'', JSON.stringify(mode)));
    const result = run(root, 'build');

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr.includes('/pools/0/rolls'), mode === 'warn');
  }
});

test('passes staged output to the optional Creator Tools CLI and retains the previous pack on error', async (t) => {
  const root = await setup(t, 'validation');
  const first = run(root, 'build');

  assert.equal(first.status, 0, first.stderr);
  const output = join(root, 'dist/gameplay/loot_tables/ranger_supplies.json');
  const saved = await readFile(output, 'utf8');
  const toolRoot = join(root, 'tools');
  const cli = join(toolRoot, 'node_modules/@minecraft/creator-tools');

  await mkdir(cli, { recursive: true });
  await writeFile(join(cli, 'package.json'), JSON.stringify({ name: '@minecraft/creator-tools', type: 'module', bin: { mct: './mct.js' } }));
  await writeFile(join(cli, 'mct.js'), `
    import assert from 'node:assert/strict';
    import { readFileSync } from 'node:fs';
    import { join } from 'node:path';
    const project = process.argv[process.argv.indexOf('-i') + 1];
    const file = 'behavior_packs/pack-0/loot_tables/ranger_supplies.json';
    assert.ok(process.argv.includes('--offline'));
    assert.match(readFileSync(join(project, file), 'utf8'), /compass/);
    console.log(JSON.stringify({ command: 'validate', projects: [{ items: [
      { type: 'error', generatorId: 'CHECK', path: '/' + file, message: 'Rejected staged loot table' }
    ] }] }));
  `);
  const config = join(root, 'config.mts');
  const source = await readFile(config, 'utf8');

  await writeFile(config, source.replace('mode: \'strict\'', 'mode: \'strict\', creatorTools: { mode: \'strict\', projectRoot: ' + JSON.stringify(toolRoot) + ' }'));
  const rejected = run(root, 'build');

  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /gameplay\/loot_tables\/ranger_supplies.json.*\[CHECK\] Rejected staged loot table/);
  assert.equal(await readFile(output, 'utf8'), saved);
});

test('validates all eligible behavior packs and allows selection by pack ID', async (t) => {
  const root = await setup(t, 'validation');
  const second = join(root, 'packs/LodgeBP');

  await cp(join(root, 'packs/BP'), second, { recursive: true });
  const lodgeManifest = join(second, 'manifest.json');
  const manifest = JSON.parse(await readFile(lodgeManifest, 'utf8'));

  manifest.header.uuid = '285d43cc-c9c3-4f3a-ad10-87d0946ca7ad';
  manifest.modules[0].uuid = '3ab5deaa-cb05-4d33-b411-a7c92c099e87';
  await writeFile(lodgeManifest, JSON.stringify(manifest));

  const config = join(root, 'config.mts');
  const both = (await readFile(config, 'utf8')).replace('import { defineConfig }', 'import { apply, defineConfig }')
    .replace('gameplay: \'packs/BP\'', 'gameplay: \'packs/BP\', lodge: \'packs/LodgeBP\'');

  await writeFile(config, both);
  const ready = run(root, 'build');

  assert.equal(ready.status, 0, ready.stderr);
  const firstTable = join(root, 'packs/BP/loot_tables/ranger_supplies.ts');
  const secondTable = join(second, 'loot_tables/ranger_supplies.ts');
  const original = await readFile(firstTable, 'utf8');
  const broken = 'export default { pools: [{ rolls: "wrong", entries: [] }] };';

  await Promise.all([writeFile(firstTable, broken), writeFile(secondTable, broken)]);
  const failed = run(root, 'build');

  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /gameplay\/loot_tables\/ranger_supplies.json\/pools\/0\/rolls/);
  assert.match(failed.stderr, /lodge\/loot_tables\/ranger_supplies.json\/pools\/0\/rolls/);

  await writeFile(firstTable, original);
  await writeFile(config, both.replace('validation({ mode: \'strict\' })',
    'apply(validation({ mode: \'strict\' }), { packs: [\'gameplay\'] })'));
  const selected = run(root, 'build');

  assert.equal(selected.status, 0, selected.stderr);
  assert.match(await readFile(join(root, 'dist/lodge/loot_tables/ranger_supplies.json'), 'utf8'), /wrong/);
});
