import assert from 'node:assert/strict';
import { readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { run, setup } from './fixtures.ts';

test('projects loot per behavior pack with private inputs and registration in the authored entry', async (t) => {
  const root = await setup(t, 'server-loot');
  const output = join(root, 'dist');
  const file = (path: string) => readFile(join(output, path), 'utf8');
  const built = run(root, 'build');

  assert.equal(built.status, 0, built.stderr);

  const native = JSON.parse(await file('ranger/loot_tables/rewards/sentinel.json'));

  assert.ok(native.pools[0].entries[0].functions.some((entry: { function: string }) => entry.function === 'specific_enchants'));
  assert.match(JSON.stringify(native), /@bedrock-core\/loot\//);
  assert.doesNotMatch(JSON.stringify(native), /ranger:inscribe/);
  const ranger = await file('ranger/scripts/main.js');
  const workshop = await file('workshop/scripts/main.js');

  assert.match(ranger, /ranger:patrol_bonus/);
  assert.match(ranger, /ranger:on_patrol/);
  assert.match(ranger, /ranger:inscribe/);
  assert.match(ranger, /ranger-entry/);
  assert.match(ranger, /export \{ .* as default \}/);
  const installsLoot = ranger.indexOf('registerGeneratedPackLoot(' + JSON.stringify('ranger'));

  assert.ok(installsLoot >= 0 && installsLoot < ranger.indexOf('core.register('));
  assert.doesNotMatch(ranger, /workshop:rewards\/tools/);
  assert.match(workshop, /workshop:rewards\/tools/);
  assert.doesNotMatch(workshop, /ranger:patrol_bonus/);
  const transfer = await file('ranger/entities/ranger/__core_loot_transfer_v1.json');

  assert.match(transfer, /ranger:__core_loot_transfer_v1/);
  await assert.rejects(file('workshop/entities/workshop/__core_loot_transfer_v1.json'), { code: 'ENOENT' });

  assert.deepEqual(await readdir(join(output, 'outpost')), ['loot_tables', 'manifest.json']);
  assert.match(await file('outpost/loot_tables/chests/supplies.json'), /minecraft:bread/);

  for (const path of ['ranger/loot_tables/modifiers/patrol_bonus.json', 'ranger/loot_tables/predicates/on_patrol.json']) {
    await assert.rejects(file(path), { code: 'ENOENT' });
  }

  const warm = run(root, 'build');

  assert.equal(warm.status, 0, warm.stderr);
  const reused = JSON.parse(warm.stdout).compilations as { id: string; status: string }[];

  assert.ok(reused.some(entry => entry.id === 'finalize:ranger:server' && entry.status === 'cached'));
  assert.equal(await file('ranger/scripts/main.js'), ranger);

  await rm(join(root, 'packs/Ranger/loot_tables/modifiers/patrol_bonus.ts'));
  const changed = run(root, 'build');

  assert.equal(changed.status, 0, changed.stderr);
  assert.doesNotMatch(await file('ranger/scripts/main.js'), /ranger:patrol_bonus/);
  assert.ok(JSON.parse(changed.stdout).compilations.some((entry: { id: string; status: string }) =>
    entry.id === 'finalize:workshop:server' && entry.status === 'cached'));
  assert.equal(await file('workshop/scripts/main.js'), workshop);
});

test('rejects extended loot in data-only packs and preserves the published snapshot', async (t) => {
  const root = await setup(t, 'server-loot');
  const original = run(root, 'build');

  assert.equal(original.status, 0, original.stderr);
  const path = 'loot_tables/chests/supplies.json';
  const published = join(root, 'dist/outpost', path);
  const previous = await readFile(published, 'utf8');
  const authored = join(root, 'packs/Outpost', path);
  const data = JSON.parse(await readFile(authored, 'utf8'));

  await writeFile(authored, JSON.stringify({ ...data, id: 'outpost:supplies' }));
  const failed = run(root, 'build');

  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /outpost.*extended loot requires a scripted pack/);
  assert.equal(await readFile(published, 'utf8'), previous);
});
