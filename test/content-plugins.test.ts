import assert from 'node:assert/strict';
import { cp, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { validatePackContent } from '../packages/validation/src/content.ts';
import { run, setup } from './fixtures.ts';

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

test('requires Creator Tools on staged output in every type mode and retains the previous pack on error', async (t) => {
  const root = await setup(t, 'validation');
  const first = run(root, 'build');

  assert.equal(first.status, 0, first.stderr);
  const output = join(root, 'dist/gameplay/loot_tables/ranger_supplies.json');
  const saved = await readFile(output, 'utf8');
  const cli = join(root, 'node_modules/@minecraft/creator-tools');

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

  for (const mode of [undefined, 'warn', 'strict', 'skip']) {
    await writeFile(config, source.replace('{ mode: \'strict\' }', mode ? JSON.stringify({ mode }) : ''));
    const rejected = run(root, 'build');

    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stderr, /gameplay\/loot_tables\/ranger_supplies.json.*\[CHECK\] Rejected staged loot table/);
    assert.equal(await readFile(output, 'utf8'), saved);
  }

  await assert.rejects(validatePackContent({
    packs: [{ id: 'gameplay', kind: 'behavior', path: join(root, 'dist/gameplay') }],
    projectRoot: root, mode: 'skip',
  }), /\[CHECK\] Rejected staged loot table/);

  await writeFile(join(cli, 'mct.js'), 'process.exitCode = 2;');
  const unavailable = run(root, 'build');

  assert.notEqual(unavailable.status, 0);
  assert.match(unavailable.stderr, /Creator Tools validation could not complete/);
  assert.equal(await readFile(output, 'utf8'), saved);
});

test('validates all eligible packs in the selected profile', async (t) => {
  const root = await setup(t, 'validation');
  const second = join(root, 'packs/LodgeBP');

  await cp(join(root, 'packs/BP'), second, { recursive: true });
  const lodgeManifest = join(second, 'manifest.json');
  const manifest = JSON.parse(await readFile(lodgeManifest, 'utf8'));

  manifest.header.uuid = '285d43cc-c9c3-4f3a-ad10-87d0946ca7ad';
  manifest.modules[0].uuid = '3ab5deaa-cb05-4d33-b411-a7c92c099e87';
  await writeFile(lodgeManifest, JSON.stringify(manifest));

  const config = join(root, 'config.mts');
  const originalConfig = await readFile(config, 'utf8');
  const both = originalConfig.replace('gameplay: { input: \'packs/BP\', output: \'dist/gameplay\' },',
    'gameplay: { input: \'packs/BP\', output: \'dist/gameplay\' },\n        lodge: { input: \'packs/LodgeBP\', output: \'dist/lodge\' },');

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
  const lodgeOutput = join(root, 'dist/lodge/loot_tables/ranger_supplies.json');
  const previous = await readFile(lodgeOutput, 'utf8');

  await writeFile(config, originalConfig);
  const selected = run(root, 'build');

  assert.equal(selected.status, 0, selected.stderr);
  assert.equal(await readFile(lodgeOutput, 'utf8'), previous);
});
