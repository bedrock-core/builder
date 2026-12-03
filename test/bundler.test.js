import { manifestFor } from '../test-support/manifest.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { bundleScripts } from '../packages/bundler/src/index.ts';
import { runBuild } from '../src/run.ts';

async function fixture(t) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'builder-bundler-')));

  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'packs/BP/scripts'), { recursive: true });
  await writeFile(path.join(root, 'packs/BP/manifest.json'), JSON.stringify(manifestFor('script', 'scripts/main.ts')));
  await writeFile(path.join(root, 'packs/BP/scripts/custom.js'), 'export const custom = true;');
  const config = {
    name: 'Bundle',
    authors: [],
    targetVersion: '1.26.50',

    packs: { behaviorPack: './packs/BP' },
    bedrockCore: {
      formatVersion: '1.0.0',
      profiles: {
        default: {
          stages: { bundler: { debug: true } },
          export: { behaviorPack: './dist/behaviorPack' },
        },
      },
    },
  };
  const configPath = path.join(root, 'config.json');

  await writeFile(configPath, JSON.stringify(config));

  return { root, config, configPath };
}

test('standalone API bundles TS, JS and JSON without the runner', async (t) => {
  const { root } = await fixture(t);

  await writeFile(path.join(root, 'value.json'), '{"value":7}');
  await writeFile(path.join(root, 'helper.js'), 'export const double = x => x * 2;');
  await writeFile(
    path.join(root, 'main.ts'),
    `import data from './value.json'; import { double } from './helper.js'; export const result: number = double(data.value);`,
  );
  const result = await bundleScripts({
    root,
    entry: 'main.ts',
    outfile: './out/main.mjs',
    debug: true,
  });

  assert.equal((await import(pathToFileURL(path.join(root, 'out/main.mjs')).href)).result, 14);
  assert.equal(result.files.length, 2);
  assert.equal(
    result.inputs.some(file => file.endsWith('value.json')),
    true,
  );
});
test('bundles pack-local loot data from JSON and Generator templates', async (t) => {
  const { root, configPath } = await fixture(t);
  const pack = path.join(root, 'packs/BP');
  const predicate = path.join(pack, 'loot_tables/predicates/hunter.json');
  const generated = path.join(pack, 'loot_tables/modifiers/zombie.ts');
  const native = path.join(pack, 'loot_tables/entities/vanilla.json');
  const mixed = path.join(pack, 'loot_tables/arbitrary/nested/reward.json');
  const chest = path.join(pack, 'loot_tables/chests/vault.json');
  const named = path.join(pack, 'loot_tables/rewards/named.json');
  const runtime = path.join(root, 'node_modules/@bedrock-core/server-runtime');

  for (const file of [predicate, generated, native, mixed, chest, named, path.join(runtime, 'index.js')]) {
    await mkdir(path.dirname(file), { recursive: true });
  }

  await writeFile(generated, 'export default { id: "fixture:zombie", target: { source: "entity_death", entity: "minecraft:zombie" }, pools: [] };');
  const nativeEgg = JSON.stringify({ pools: [{ rolls: 1, conditions: [{ condition: 'has_variant', value: 3 }],
    entries: [{ type: 'item', name: 'minecraft:pig_spawn_egg', functions: [{ function: 'set_actor_id' }] }] }] });

  await writeFile(native, nativeEgg);
  const conditions = [{ condition: 'minecraft:killed_by_player_or_pets' }];
  const enchant = { function: 'specific_enchants', enchants: [{ id: 'sharpness', level: 2 }] };
  const step = { function: 'fixture:inscribe', label: 'Captain' };
  const original = { type: 'item', name: 'minecraft:book', functions: [{ function: 'set_lore', lore: ['Guild'] }] };
  const chestTable = { pools: [{ rolls: 1, entries: [original] }] };
  const reward = { pools: [{ rolls: 1, conditions, entries: [{ type: 'item', name: 'minecraft:iron_sword', functions: [enchant, step] }, original] }] };

  await writeFile(chest, JSON.stringify(chestTable));
  await writeFile(named, JSON.stringify({ id: 'fixture:treasure', ...chestTable }));
  await writeFile(mixed, JSON.stringify(reward));
  await writeFile(path.join(pack, 'manifest.json'), JSON.stringify({ ...manifestFor('script', 'scripts/main.ts'), namespace: 'fixture' }));
  await writeFile(path.join(runtime, 'package.json'), JSON.stringify({ type: 'module', exports: {
    '.': './index.js', './loot/publish': './index.js', './loot/support.json': './support.json',
  } }));
  await writeFile(path.join(runtime, 'support.json'), JSON.stringify({
    conditions: { match_tool: {}, random_chance: { chance: true } }, functions: { set_lore: { lore: true } },
    componentTargets: { this: 'entity', attacker: 'entity', block: 'block', tool: 'item', item: 'item' },
    entityValueComponents: { 'minecraft:variant': true, 'minecraft:color': true },
    compositeEntries: { 'core:group': true, 'core:alternatives': true },
    entityConditions: { is_baby: {} }, nativeItemConditions: { random_chance: true, random_difficulty_chance: true },
    nativeItemFunctions: { specific_enchants: {}, set_actor_id: { id: 'string' }, fill_container: { loot_table: 'string' } },
    equipmentSlots: { 'slot.armor.head': true },
  }));
  await writeFile(path.join(runtime, 'index.js'), `const packs = new Map();
    export function registerGeneratedPackLoot(namespace, serialized) { packs.set(namespace, JSON.parse(serialized)); }
    export const core = { register: ({ manifest }) => packs.get(manifest.namespace) };`);
  await writeFile(path.join(pack, 'scripts/main.ts'), `import { core } from '@bedrock-core/server-runtime';
    import manifest from '../manifest.json';
    export const data = core.register({ manifest });`);

  for (const tag of ['hunter', 'veteran']) {
    const document = { id: 'fixture:hunter', conditions: [{ condition: 'core:killer_has_tag', tag }] };

    await writeFile(predicate, JSON.stringify(document));
    const result = await runBuild({ configPath, logger: {} });
    const output = result.outputPaths.behaviorPack;
    const script = await readFile(path.join(output, 'scripts/main.js'));
    const { data } = await import(`data:text/javascript;base64,${script.toString('base64')}`);

    assert.deepEqual(data.predicates, [document]);
    assert.equal(data.modifiers[0].id, 'fixture:zombie');
    assert.equal(await readFile(path.join(output, 'loot_tables/entities/vanilla.json'), 'utf8'), nativeEgg);
    const projection = JSON.parse(await readFile(path.join(output, 'loot_tables/arbitrary/nested/reward.json'), 'utf8'));
    const table = data.tables.find(table => table.id === 'fixture:arbitrary/nested/reward');

    assert.deepEqual(projection.pools[0].conditions, [{ condition: 'killed_by_player_or_pets' }]);
    assert.deepEqual(projection.pools[0].entries[0].functions, [{ function: 'set_lore', lore: ['§0@bedrock-core/loot/' + table.steps[0].key] }, enchant]);
    assert.deepEqual(table.steps[0].functions, [step]);
    assert.equal(table.steps.length, 1);
    assert.deepEqual(projection.pools[0].entries[1], original);
    assert.equal(await readFile(path.join(output, 'loot_tables/chests/vault.json'), 'utf8'), JSON.stringify(chestTable));
    assert.deepEqual(JSON.parse(await readFile(path.join(output, 'loot_tables/rewards/named.json'), 'utf8')), chestTable);
    assert.deepEqual(data.tables.find(table => table.id === 'fixture:treasure').steps, []);
    assert.deepEqual(JSON.parse(await readFile(mixed, 'utf8')), reward);
    await assert.rejects(readFile(path.join(output, 'loot_tables/predicates/hunter.json')), { code: 'ENOENT' });
    await assert.rejects(readFile(path.join(output, 'loot_tables/modifiers/zombie.json')), { code: 'ENOENT' });
  }

  const mining = path.join(pack, 'loot_tables/modifiers/mining.json');
  const toolCondition = { 'condition': 'match_tool', 'item': 'minecraft:iron_pickaxe', 'minecraft:match_tool_filter_any': ['minecraft:is_pickaxe'] };
  const modifier = { id: 'fixture:mining', target: { source: 'block_break', block: 'minecraft:stone' },
    conditions: [{ condition: 'core:not', term: toolCondition }], pools: [{ entries: [{
      type: 'item', name: 'minecraft:iron_sword', functions: [{ ...enchant, conditions: [{ condition: 'minecraft:random_chance', chance: 0.5 }] }],
    }] }] };

  const gear = { id: 'fixture:gear', target: { source: 'entity_equipment', entity: 'minecraft:zombie', slot: 'slot.armor.head' }, table: 'fixture:treasure' };
  const equipmentFile = path.join(pack, 'loot_tables/modifiers/equipment.json');
  const parentPath = path.join(pack, 'loot_tables/rewards/parent.json');

  const manifestPath = path.join(pack, 'manifest.json');
  const localManifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const relics = { namespace: 'relics', uuid: '709c17ee-648d-41d6-8836-1f4373c50511', version: '1.0.0' };

  const difficulty = { condition: 'minecraft:random_difficulty_chance', default_chance: 0, hard: 1 };
  const baby = { condition: 'is_baby' };
  const actor = { function: 'set_actor_id', id: 'minecraft:sheep' };
  const contents = { function: 'fill_container', loot_table: 'loot_tables/rewards/named.json', conditions: [difficulty] };
  const lore = { function: 'set_lore', lore: ['Reward'] };
  const nursery = { id: 'fixture:nursery', target: { source: 'entity_death', entity: 'fixture:mob' },
    conditions: [{ condition: 'core:any_of', terms: [baby] }], pools: [{ entries: [
      { type: 'item', name: 'minecraft:pig_spawn_egg', functions: [actor, { ...lore, conditions: [baby] }] },
      { type: 'item', name: 'minecraft:chest', functions: [contents] },
      { type: 'item', name: 'minecraft:paper', functions: [{ ...lore, conditions: [difficulty] }] },
    ] }] };
  const nurseryFile = path.join(pack, 'loot_tables/modifiers/nursery.json');

  for (const [fn, error] of [
    [{ function: 'set_actor_id' }, /set_actor_id.*explicit 'id'/],
    [{ ...actor, id: ' ' }, /set_actor_id.*explicit 'id'/],
    [{ function: 'fill_container' }, /fill_container.*explicit 'loot_table'/],
    [{ ...actor, conditions: [{ condition: 'has_variant', value: 3 }] }, /require the original loot context/],
  ]) {
    const invalid = { ...nursery, pools: [{ entries: [{ type: 'item', name: 'minecraft:pig_spawn_egg', functions: [fn] }] }] };

    await writeFile(nurseryFile, JSON.stringify(invalid));
    await assert.rejects(runBuild({ configPath, logger: {} }), error);
  }

  await writeFile(nurseryFile, JSON.stringify({ ...nursery, target: modifier.target }));
  await assert.rejects(runBuild({ configPath, logger: {} }), /nursery.json.*is_baby.*original mob/);
  await writeFile(nurseryFile, JSON.stringify(nursery));

  const component = (target, component) => ({ condition: 'core:has_component', target, component });
  const variant = { condition: 'core:entity_component_value', target: 'this', component: 'minecraft:variant', value: 0 };
  const grouped = { type: 'core:group', conditions: [variant], children: [{ type: 'item', name: 'minecraft:stick' }] };
  const alternatives = { type: 'alternatives', children: [
    { ...grouped, children: [{ type: 'minecraft:item', name: 'minecraft:stick' }] },
    { type: 'empty' },
  ] };

  await writeFile(named, JSON.stringify({ id: 'fixture:treasure', pools: [{ entries: [alternatives] }] }));
  const ordered = await runBuild({ configPath, logger: {} });
  const orderedBundle = await readFile(path.join(ordered.outputPaths.behaviorPack, 'scripts/main.js'));
  const published = await import(`data:text/javascript;base64,${orderedBundle.toString('base64')}`);
  const projectedTable = published.data.tables.find(table => table.id === 'fixture:treasure');

  assert.deepEqual(projectedTable.steps[0].pools[0].entries, [{ type: 'core:alternatives', children: [grouped, { type: 'empty' }] }]);

  const previewEntry = { type: 'alternatives', children: [
    { type: 'minecraft:alternatives', conditions: [{ condition: 'minecraft:random_chance', chance: 1 }], children: [
      { type: 'minecraft:loot_table', name: 'loot_tables/chests/vault.json', weight: 3, quality: 1 },
    ] },
    { type: 'minecraft:empty' },
  ] };
  const previewTable = { format_version: '1.27.0', pools: [{ rolls: 1, entries: [previewEntry] }] };

  await writeFile(named, JSON.stringify({ id: 'fixture:treasure', ...previewTable }));
  const preview = await runBuild({ configPath, logger: {} });
  const previewOutput = preview.outputPaths.behaviorPack;
  const previewBundle = await readFile(path.join(previewOutput, 'scripts/main.js'));
  const previewData = await import(`data:text/javascript;base64,${previewBundle.toString('base64')}`);
  const previewPublished = previewData.data.tables.find(table => table.id === 'fixture:treasure');

  assert.deepEqual(previewPublished.steps, []);
  assert.deepEqual(previewPublished.includes, ['chests/vault']);
  previewEntry.children[0].conditions[0].condition = 'random_chance';
  assert.deepEqual(JSON.parse(await readFile(path.join(previewOutput, 'loot_tables/rewards/named.json'), 'utf8')), previewTable);

  await writeFile(named, JSON.stringify({ id: 'fixture:treasure', ...chestTable }));
  const charged = { source: 'block_break', block: { has_component: 'other:charged' } };
  const sdk = path.join(root, 'node_modules/@minecraft/server');

  await mkdir(sdk, { recursive: true });
  await writeFile(path.join(sdk, 'index.d.ts'), [
    'export enum EntityComponentTypes { Health = "minecraft:health" }',
    'export enum BlockComponentTypes { Inventory = "minecraft:inventory" }',
    'export enum ItemComponentTypes { Durability = "minecraft:durability" }',
  ].join('\n'));
  await writeFile(mining, JSON.stringify({ ...modifier, target: charged, conditions: [component('this', 'minecraft:health')],
    pools: [{ entries: [{ type: 'item', name: 'minecraft:stick', functions: [
      { ...lore, conditions: [{ condition: 'core:not', term: component('item', 'other:mark') }] },
    ] }] }] }));
  await runBuild({ configPath, logger: {} });

  for (const [changes, error] of [
    [{ conditions: [{ ...variant, value: '0' }] }, /numeric value/],
    [{ conditions: [{ condition: 'core:entity_property', target: 'block', property: 'test:active', value: false }] }, /target 'this' or 'attacker'/],
    [{ pools: [{ entries: [{ type: 'core:alternatives', children: [{ type: 'empty', conditions: [{ condition: 'relics:qualified' }] }] }] }] }, /manifest dependencies/],
    [{ conditions: [{ condition: 'core:not', term: component('this', 'minecraft:damage_sensor') }] }, /mining.json.*does not expose entity component/],
    [{ conditions: [component('tool', 'minecraft:health')] }, /mining.json.*does not expose item component/],
    [{ conditions: [component('item', 'other:mark')] }, /mining.json.*requires an item function/],
    [{ target: { source: 'block_break', block: { has_component: 'other:charged', ignored: true } } }, /mining.json.*target.block/],
  ]) {
    await writeFile(mining, JSON.stringify({ ...modifier, ...changes }));
    await assert.rejects(runBuild({ configPath, logger: {} }), error);
  }

  await writeFile(mining, JSON.stringify({ ...modifier, conditions: [{ condition: 'core:not', term: { condition: 'relics:qualified' } }] }));
  await assert.rejects(runBuild({ configPath, logger: {} }), /mining.json.*relics:qualified.*manifest dependencies of 'fixture'/);
  await writeFile(manifestPath, JSON.stringify({ ...localManifest, optionalDependencies: [relics] }));
  await writeFile(mining, JSON.stringify({ ...modifier, conditions: [], pools: [{ rolls: 1, entries: [
    { type: 'item', name: 'minecraft:emerald', functions: [{ function: 'relics:stamp' }] },
  ] }] }));
  await assert.rejects(runBuild({ configPath, logger: {} }), /mining.json.*relics:stamp.*manifest dependencies of 'fixture'/);
  const filtered = { function: 'core:filtered', item_filter: { item: 'minecraft:emerald' }, on_pass: [
    { function: 'core:filtered', item_filter: {}, on_fail: { function: 'relics:stamp' } },
  ] };

  await writeFile(mining, JSON.stringify({ ...modifier, conditions: [], pools: [{ entries: [
    { type: 'item', name: 'minecraft:emerald', functions: [filtered] },
  ] }] }));
  await assert.rejects(runBuild({ configPath, logger: {} }), /mining.json.*relics:stamp.*manifest dependencies of 'fixture'/);
  await writeFile(manifestPath, JSON.stringify({ ...localManifest, dependencies: [...(localManifest.dependencies ?? []), relics] }));
  await runBuild({ configPath, logger: {} });
  await writeFile(manifestPath, JSON.stringify(localManifest));
  await writeFile(mining, JSON.stringify(modifier));
  await writeFile(equipmentFile, JSON.stringify({ ...gear, pools: [] }));
  await assert.rejects(runBuild({ configPath, logger: {} }), /equipment.json.*native gear table/);
  await writeFile(equipmentFile, JSON.stringify(gear));
  await writeFile(parentPath, JSON.stringify({ pools: [{ rolls: 1, entries: [{ type: 'loot_table', name: 'loot_tables/rewards/named.json' }] }] }));
  await writeFile(mining, JSON.stringify({ ...modifier, target: { source: 'container_open', table: 'fixture:treasure' } }));
  await assert.rejects(runBuild({ configPath, logger: {} }), /mining.json.*unsupported loot source 'container_open'/);
  await writeFile(mining, JSON.stringify({ ...modifier, modify_drops: [] }));
  await assert.rejects(runBuild({ configPath, logger: {} }), /mining.json.*block_break supports bonus pools only/);
  await writeFile(mining, JSON.stringify(modifier));
  const built = await runBuild({ configPath, logger: {} });
  const script = await readFile(path.join(built.outputPaths.behaviorPack, 'scripts/main.js'));
  const { data } = await import(`data:text/javascript;base64,${script.toString('base64')}`);

  assert.deepEqual(data.modifiers.find(rule => rule.id === modifier.id).conditions, modifier.conditions);
  const bonusEntry = data.modifiers.find(rule => rule.id === modifier.id).pools[0].entries[0];
  const bonusTable = data.tables.find(table => table.id === bonusEntry.name);
  const bonus = JSON.parse(await readFile(path.join(built.outputPaths.behaviorPack, 'loot_tables', bonusTable.path + '.json'), 'utf8'));

  assert.deepEqual(bonus.pools[0].entries[0].functions[0].conditions, [{ condition: 'random_chance', chance: 0.5 }]);
  assert.deepEqual(data.modifiers.find(rule => rule.id === gear.id), gear);
  const generatedEntries = data.modifiers.find(rule => rule.id === nursery.id).pools[0].entries;
  const nativeFunctions = [];

  for (const entry of generatedEntries) {
    const table = data.tables.find(table => table.id === entry.name);
    const document = JSON.parse(await readFile(path.join(built.outputPaths.behaviorPack, 'loot_tables', table.path + '.json'), 'utf8'));

    nativeFunctions.push(document.pools[0].entries[0].functions);
  }

  const nativeDifficulty = { ...difficulty, condition: 'random_difficulty_chance' };

  assert.deepEqual(nativeFunctions, [[actor], [{ ...contents, conditions: [nativeDifficulty] }], [{ ...lore, conditions: [nativeDifficulty] }]]);
  assert.deepEqual(generatedEntries[0].functions, [{ ...lore, conditions: [baby] }]);
  assert.deepEqual(data.tables.find(table => table.id === 'fixture:rewards/parent').includes, ['rewards/named']);

  const itemModifier = path.join(pack, 'loot_tables/item_modifiers/smelt.json');

  await mkdir(path.dirname(itemModifier), { recursive: true });
  await writeFile(itemModifier, JSON.stringify({ id: 'fixture:smelt', functions: [{ function: 'minecraft:furnace_smelt' }] }));
  await assert.rejects(runBuild({ configPath, logger: {} }), /smelt.json.*furnace_smelt.*original Bedrock roll/);
  await writeFile(itemModifier, JSON.stringify({ id: 'fixture:smelt', functions: [
    { function: 'core:filtered', item_filter: {}, on_fail: { function: 'minecraft:furnace_smelt' } },
  ] }));
  await assert.rejects(runBuild({ configPath, logger: {} }), /smelt.json.*furnace_smelt.*original Bedrock roll/);
  await writeFile(itemModifier, JSON.stringify({ id: 'fixture:smelt', functions: [{ function: 'minecraft:set_lore' }] }));
  await assert.rejects(runBuild({ configPath, logger: {} }), /set_lore.*requires 'lore'/);
  await writeFile(itemModifier, JSON.stringify({ id: 'fixture:smelt', functions: [{ function: 'minecraft:set_lore', lore: ['hot'] }] }));
  await writeFile(equipmentFile, JSON.stringify({ ...gear, target: { ...gear.target, slot: 'slot.armor.body' } }));
  await assert.rejects(runBuild({ configPath, logger: {} }), /equipment.json.*equipment slot/);
  await writeFile(equipmentFile, JSON.stringify(gear));
  await writeFile(predicate, JSON.stringify({ id: 'fixture:hunter', conditions: [{ condition: 'core:not', term: { condition: 'killed_by_player_or_pets' } }] }));
  await assert.rejects(runBuild({ configPath, logger: {} }), /hunter.json.*killed_by_player_or_pets.*original Bedrock roll/);
  await writeFile(predicate, JSON.stringify({ id: 'fixture:hunter', conditions: [{ condition: 'fixture:rank', terms: ['opaque payload'] }] }));

  reward.pools[0].entries[0].functions = [step, enchant];
  await writeFile(mixed, JSON.stringify(reward));
  await assert.rejects(runBuild({ configPath, logger: {} }), /reward.json.*specific_enchants.*before the first @bedrock-core function/);
});

test('exported source maps retain authored and external source paths on cold and cached builds', async (t) => {
  const { root, configPath } = await fixture(t);
  const external = await realpath(await mkdtemp(path.join(tmpdir(), 'builder-map-dependency-')));

  t.after(() => rm(external, { recursive: true, force: true }));
  const dependency = path.join(external, 'value.ts');
  const entry = path.join(root, 'packs/BP/scripts/main.ts');

  await writeFile(dependency, 'export const value: number = 42;');
  await writeFile(entry, `import { value } from ${JSON.stringify(dependency)}; export const result: number = value;`);

  for (let build = 0; build < 2; build++) {
    const result = await runBuild({ configPath, logger: {} });
    const file = path.join(result.outputPaths.behaviorPack, 'scripts/main.js.map');
    const map = JSON.parse(await readFile(file, 'utf8'));
    const originals = new Set(map.sources.map(source => path.resolve(path.dirname(file), source)));

    assert.equal(originals.has(entry), true, 'Authored frames must point to the project, after staging is removed');
    assert.equal(originals.has(dependency), true, 'External frames must survive map relocation to the exported pack');
    assert.equal(map.file, 'main.js');
  }
});

test('runner bundles a generated artifact and project npm dependency without other stages', async (t) => {
  const { root, config, configPath } = await fixture(t);

  await mkdir(path.join(root, 'node_modules/test-dependency'), { recursive: true });
  await writeFile(
    path.join(root, 'node_modules/test-dependency/package.json'),
    '{"name":"test-dependency","type":"module","exports":"./index.js"}',
  );
  await writeFile(
    path.join(root, 'node_modules/test-dependency/index.js'),
    'export const multiplier = 3;',
  );
  await writeFile(
    path.join(root, 'packs/BP/scripts/main.ts'),
    `import data from '@bedrock-core/generated/items'; import { multiplier } from 'test-dependency'; export const result = data.value * multiplier;`,
  );
  await writeFile(
    path.join(root, 'generate.ts'),
    `import { writeFile, realpath } from 'node:fs/promises'; import path from 'node:path'; export async function run(ctx) { const file = path.join(ctx.generatedDir, 'items.json'); await writeFile(file, '{"value":9}'); await ctx.registerArtifact('items', file); }`,
  );
  config.bedrockCore.plugins = { items: { module: './generate.ts' } };
  const profile = config.bedrockCore.profiles.default;

  profile.steps = [{ plugin: 'items', before: 'bundler' }];
  profile.stages.bundler.generatedImports = { '@bedrock-core/generated/items': 'items' };
  await writeFile(configPath, JSON.stringify(config));
  const result = await runBuild({ configPath, logger: {} });

  for (let build = 0; build < 2; build++) {
    const exported = build === 0 ? result : await runBuild({ configPath, logger: {} });
    const map = JSON.parse(await readFile(path.join(exported.outputPaths.behaviorPack, 'scripts/main.js.map'), 'utf8'));

    for (const source of map.sources) {
      await readFile(source);
    }

    const generated = map.sources.find(source => source.endsWith('/items.json'));

    assert.ok(generated, 'Generated sources must remain available after staged build cleanup');
    assert.equal(JSON.parse(await readFile(generated, 'utf8')).value, 9);
  }

  const bundle = await readFile(
    path.join(result.outputPaths.behaviorPack, 'scripts/main.js'),
    'utf8',
  );
  const executable = path.join(root, 'verify.mjs');

  await writeFile(executable, bundle);
  assert.equal((await import(pathToFileURL(executable).href)).result, 27);
  assert.equal(
    result.artifacts.some(artifact => artifact.id === 'bundler:behaviorPack:scripts/main.js:script'),
    true,
  );
  assert.deepEqual(await readdir(path.join(root, 'packs/BP/scripts')), ['custom.js', 'main.ts']);
  assert.equal(
    await readFile(path.join(result.outputPaths.behaviorPack, 'scripts/custom.js'), 'utf8'),
    'export const custom = true;',
  );
});
test('Minecraft imports remain external and staged tsconfig aliases resolve', async (t) => {
  const { root, configPath } = await fixture(t);

  await writeFile(path.join(root, 'helper.ts'), 'export const value = 12;');
  await writeFile(path.join(root, 'heads.json'), '["test:coral"]');
  await writeFile(path.join(root, 'heads.d.json.ts'), 'declare const heads: string[]; export default heads;');
  await writeFile(
    path.join(root, 'tsconfig.json'),
    JSON.stringify({ compilerOptions: { baseUrl: '.', allowArbitraryExtensions: true, paths: { '@local/*': ['./*'] } } }),
  );
  await writeFile(
    path.join(root, 'packs/BP/scripts/main.ts'),
    `import { value } from '@local/helper'; import heads from '@local/heads.json'; import { world } from '@minecraft/server'; world.sendMessage(String(value) + heads[0]);`,
  );
  await runBuild({ configPath, logger: {} });
  const output = await readFile(path.join(root, 'dist/behaviorPack/scripts/main.js'), 'utf8');

  assert.match(output, /@minecraft\/server/);
  assert.doesNotMatch(output, /@local\/helper/);
  assert.match(output, /test:coral/);
});
test('bundles Minecraft npm helpers while retaining native engine imports', async (t) => {
  const { root, configPath } = await fixture(t);
  const modules = {
    'vanilla-data': ['MinecraftEntityTypes', '{ Pig: "minecraft:pig" }'],
    'math': ['helperValue', '3'],
    'common': ['commonValue', '4'],
  };

  for (const [name, [symbol, value]] of Object.entries(modules)) {
    const directory = path.join(root, 'node_modules/@minecraft', name);

    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, 'package.json'), JSON.stringify({ name: `@minecraft/${name}`, type: 'module', exports: './index.js' }));
    await writeFile(path.join(directory, 'index.js'), `export const ${symbol} = ${value};`);
  }

  await writeFile(path.join(root, 'packs/BP/scripts/main.ts'), `
    import { world } from '@minecraft/server';
    import { MinecraftEntityTypes } from '@minecraft/vanilla-data';
    import { helperValue } from '@minecraft/math';
    import { commonValue } from '@minecraft/common';
    world.sendMessage(MinecraftEntityTypes.Pig + String(helperValue + commonValue));
  `);
  const built = await runBuild({ configPath, logger: {} });
  const output = await readFile(path.join(built.outputPaths.behaviorPack, 'scripts/main.js'), 'utf8');

  assert.match(output, /from ["']@minecraft\/server["']/);
  assert.doesNotMatch(output, /from ["']@minecraft\/(?:vanilla-data|math|common)["']/);
  assert.match(output, /minecraft:pig/);
});

test('pack-local TypeScript compiles without exporting entry or unused source', async (t) => {
  const { root, config, configPath } = await fixture(t);
  const input = path.join(root, 'packs/BP/scripts/main.ts');
  const unused = path.join(root, 'packs/BP/scripts/tests/unused.ts');

  await writeFile(input, 'export const value: number = 42;');
  await mkdir(path.dirname(unused), { recursive: true });
  await writeFile(unused, 'export const unused: number = 1;');
  await writeFile(configPath, JSON.stringify(config));
  await runBuild({ configPath, logger: {} });
  assert.match(await readFile(input, 'utf8'), /number/);
  assert.match(await readFile(unused, 'utf8'), /unused/);
  assert.match(await readFile(path.join(root, 'dist/behaviorPack/scripts/main.js'), 'utf8'), /42/);
  await assert.rejects(readFile(path.join(root, 'dist/behaviorPack/scripts/main.ts')), { code: 'ENOENT' });
  await assert.rejects(readFile(path.join(root, 'dist/behaviorPack/scripts/tests/unused.ts')), { code: 'ENOENT' });
  assert.equal(JSON.parse(await readFile(path.join(root, 'dist/behaviorPack/manifest.json'), 'utf8')).modules[0].type, 'script');
});

test('invalid imports and claimed output paths keep prior exports intact', async (t) => {
  const { root, configPath } = await fixture(t);

  await mkdir(path.join(root, 'dist'));
  await writeFile(path.join(root, 'dist/previous'), 'previous');
  await writeFile(
    path.join(root, 'packs/BP/scripts/main.ts'),
    `import missing from '@bedrock-core/generated/missing'; console.log(missing);`,
  );
  await assert.rejects(runBuild({ configPath, logger: {} }), /Missing generated import/);
  assert.equal(await readFile(path.join(root, 'dist/previous'), 'utf8'), 'previous');
  await writeFile(path.join(root, 'packs/BP/scripts/main.ts'), 'export const result = 1;');
  await writeFile(path.join(root, 'packs/BP/scripts/main.js'), 'plugin-owned');
  await assert.rejects(runBuild({ configPath, logger: {} }), /collides with authored JavaScript alongside scripts\/main\.ts/);
  assert.equal(await readFile(path.join(root, 'dist/previous'), 'utf8'), 'previous');
});

test('multiple script packs bundle shared inputs before staged source cleanup', async (t) => {
  const { root, config, configPath } = await fixture(t);

  await mkdir(path.join(root, 'packs/extra/scripts'), { recursive: true });
  await writeFile(path.join(root, 'packs/BP/manifest.json'), JSON.stringify(manifestFor('script', 'scripts/start.ts')));
  await writeFile(path.join(root, 'packs/extra/manifest.json'), JSON.stringify(manifestFor('script', 'scripts/extra.ts')));
  await writeFile(path.join(root, 'packs/BP/scripts/shared.ts'), 'export const shared: number = 17;');
  await writeFile(path.join(root, 'packs/BP/scripts/start.ts'), 'export { shared } from \'./shared.ts\';');
  await writeFile(path.join(root, 'packs/extra/scripts/extra.ts'), 'export { shared } from \'../../BP/scripts/shared.ts\';');
  config.packs.extra = './packs/extra';
  config.bedrockCore.profiles.default.export.extra = './dist/extra';
  config.bedrockCore.profiles.default.stages.bundler = { debug: true };
  await writeFile(configPath, JSON.stringify(config));
  const result = await runBuild({ configPath, logger: {} });

  for (const [pack, filename] of [['behaviorPack', 'start.js'], ['extra', 'extra.js']]) {
    const output = await readFile(path.join(result.outputPaths[pack], 'scripts', filename), 'utf8');
    const executable = path.join(root, `${pack}.mjs`);

    await writeFile(executable, output);
    assert.equal((await import(pathToFileURL(executable).href)).shared, 17);
    assert.equal(result.artifacts.some(artifact => artifact.id === `bundler:${pack}:scripts/${filename}:script`), true);
  }

  await assert.rejects(readFile(path.join(result.outputPaths.behaviorPack, 'scripts/shared.ts')), { code: 'ENOENT' });
  assert.match(await readFile(path.join(root, 'packs/BP/scripts/shared.ts'), 'utf8'), /number/);
});

test('registered TypeScript inputs remain available for validation and are omitted from cold and cached exports', async (t) => {
  const { root, config, configPath } = await fixture(t);

  await writeFile(path.join(root, 'packs/BP/scripts/main.ts'), `
    import { value } from '@bedrock-core/generated/custom';
    export const result = value;
  `);
  await writeFile(path.join(root, 'produce.ts'), `
    import { writeFile, realpath } from 'node:fs/promises';
    import path from 'node:path';
    export async function run(context) {
      const file = path.join(context.packs.behaviorPack, 'scripts/generated.ts');
      await writeFile(file, 'export const value: number = 42;');
      await context.registerArtifact('custom', file, { importAs: '@bedrock-core/generated/custom' });
    }
  `);
  config.bedrockCore.plugins = { custom: { module: './produce.ts' } };
  config.bedrockCore.profiles.default.steps = [{ plugin: 'custom', before: 'bundler' }];
  await writeFile(configPath, JSON.stringify(config));
  let validated = 0;

  for (const expected of ['executed', 'cached']) {
    const result = await runBuild({
      configPath, logger: {},
      async validateArtifacts(context) {
        assert.equal(await readFile(context.artifact('custom').path, 'utf8'), 'export const value: number = 42;');
        validated++;
      },
    });

    assert.equal(result.stages.find(step => step.stage === 'bundler').status, expected);
    const output = result.outputPaths.behaviorPack;
    const source = await readFile(path.join(output, 'scripts/main.js'), 'utf8');

    assert.equal((await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`)).result, 42);
    await assert.rejects(readFile(path.join(output, 'scripts/generated.ts')), { code: 'ENOENT' });
    await assert.rejects(readFile(path.join(output, 'scripts/main.ts')), { code: 'ENOENT' });
  }

  assert.equal(validated, 2);
  assert.match(await readFile(path.join(root, 'packs/BP/scripts/main.ts'), 'utf8'), /generated\/custom/);
});

test('missing manifest sources in a later pack preserve the previous export', async (t) => {
  const { root, config, configPath } = await fixture(t);

  await writeFile(path.join(root, 'packs/BP/scripts/main.ts'), 'export const result = 1;');
  await runBuild({ configPath, logger: {} });
  const output = path.join(root, 'dist/behaviorPack/scripts/main.js');
  const previous = await readFile(output, 'utf8');

  await mkdir(path.join(root, 'second/scripts'), { recursive: true });
  await writeFile(path.join(root, 'second/manifest.json'), JSON.stringify(manifestFor('script', 'scripts/missing.js')));
  config.packs.second = './second';
  config.bedrockCore.profiles.default.export.second = './dist/second';
  await writeFile(configPath, JSON.stringify(config));
  await assert.rejects(runBuild({ configPath, logger: {} }), /scripts\/missing\.js.*does not exist/);
  assert.equal(await readFile(output, 'utf8'), previous);
});

test('a producer registers its import name once and consumers need no alias configuration', async (t) => {
  const { root, config, configPath } = await fixture(t);

  await writeFile(path.join(root, 'packs/BP/scripts/main.ts'), `
    import data from '@bedrock-core/generated/custom';
    export const result = data.value;
  `);
  await writeFile(path.join(root, 'produce.ts'), `
    import { writeFile, realpath } from 'node:fs/promises';
    import path from 'node:path';
    export async function run(context) {
      const file = path.join(context.generatedDir, 'custom.json');
      await writeFile(file, '{"value":42}');
      await context.registerArtifact('custom', file, { importAs: '@bedrock-core/generated/custom' });
    }
  `);
  config.bedrockCore.plugins = { custom: { module: './produce.ts' } };
  config.bedrockCore.profiles.default.steps = [{ plugin: 'custom', before: 'bundler' }];
  await writeFile(configPath, JSON.stringify(config));
  const result = await runBuild({ configPath, logger: {} });
  const source = await readFile(path.join(result.outputPaths.behaviorPack, 'scripts/main.js'), 'utf8');

  assert.match(source, /value: 42/);
  const artifact = result.artifacts.find(artifact => artifact.id === 'custom');

  assert.equal(artifact.importAs, '@bedrock-core/generated/custom');
  assert.match(artifact.owner, /^custom:\d+$/);
});

test('duplicate producer import names fail before replacing a successful export', async (t) => {
  const { root, config, configPath } = await fixture(t);

  await writeFile(path.join(root, 'packs/BP/scripts/main.ts'), 'export const result = 1;');
  const previous = await runBuild({ configPath, logger: {} });
  const output = path.join(previous.outputPaths.behaviorPack, 'scripts/main.js');
  const source = await readFile(output, 'utf8');

  await writeFile(path.join(root, 'produce.ts'), `
    import { writeFile, realpath } from 'node:fs/promises';
    import path from 'node:path';
    export async function run(context) {
      const file = path.join(context.generatedDir, 'custom.json');
      await writeFile(file, '{}');
      await context.registerArtifact('first', file, { importAs: '@bedrock-core/generated/custom' });
      await context.registerArtifact('second', file, { importAs: '@bedrock-core/generated/custom' });
    }
  `);
  config.bedrockCore.plugins = { custom: { module: './produce.ts' } };
  config.bedrockCore.profiles.default.steps = [{ plugin: 'custom', before: 'bundler' }];
  await writeFile(configPath, JSON.stringify(config));
  await assert.rejects(runBuild({ configPath, logger: {} }), /Generated import already registered[\s\S]*owned by first/);
  assert.equal(await readFile(output, 'utf8'), source);
});

test('a manifest plugin selects a test entry before bundling without changing the authored manifest', async (t) => {
  const { root, config, configPath } = await fixture(t);
  const manifestPath = path.join(root, 'packs/BP/manifest.json');
  const original = await readFile(manifestPath, 'utf8');

  await writeFile(path.join(root, 'packs/BP/scripts/main.ts'), 'export const mode = "production";');
  await writeFile(path.join(root, 'packs/BP/scripts/tests.ts'), 'export const mode = "tests";');
  await writeFile(path.join(root, 'manifest-plugin.ts'), `
    import { readFile, writeFile, realpath } from 'node:fs/promises';
    import path from 'node:path';
    export async function run(context) {
      const file = path.join(context.packs.behaviorPack, 'manifest.json');
      const manifest = JSON.parse(await readFile(file, 'utf8'));
      manifest.modules[0].entry = 'scripts/tests.ts';
      await writeFile(file, JSON.stringify(manifest));
    }
  `);
  config.bedrockCore.plugins = { manifest: { module: './manifest-plugin.ts' } };
  config.bedrockCore.profiles.default.steps = [{ plugin: 'manifest', before: 'bundler' }];
  await writeFile(configPath, JSON.stringify(config));
  const result = await runBuild({ configPath, logger: {} });
  const output = await readFile(path.join(result.outputPaths.behaviorPack, 'scripts/tests.js'), 'utf8');

  assert.match(output, /tests/);
  assert.doesNotMatch(output, /production/);
  assert.equal(JSON.parse(await readFile(path.join(result.outputPaths.behaviorPack, 'manifest.json'), 'utf8')).modules[0].entry, 'scripts/tests.js');
  assert.equal(await readFile(manifestPath, 'utf8'), original);
  assert.equal(result.dependencies.includes(manifestPath), true);
});

test('JavaScript manifest entries bundle in place after all shared inputs are read', async (t) => {
  const { root, configPath } = await fixture(t);
  const manifest = manifestFor('script');

  manifest.modules.push(manifestFor('script', 'scripts/other.js').modules[0]);
  await writeFile(path.join(root, 'packs/BP/manifest.json'), JSON.stringify(manifest));
  const main = path.join(root, 'packs/BP/scripts/main.js');
  const original = 'export const value = 23;';

  await writeFile(main, original);
  await writeFile(path.join(root, 'packs/BP/scripts/other.js'), 'export { value } from "./main.js";');
  const result = await runBuild({ configPath, logger: {} });

  for (const entry of ['main', 'other']) {
    const executable = path.join(root, `${entry}.mjs`);

    await writeFile(executable, await readFile(path.join(result.outputPaths.behaviorPack, `scripts/${entry}.js`), 'utf8'));
    assert.equal((await import(pathToFileURL(executable).href)).value, 23);
  }

  assert.equal(await readFile(main, 'utf8'), original);
});

test('explicit TypeScript manifest entries select their exact source and export JavaScript paths', async (t) => {
  const { root, configPath } = await fixture(t);
  const pack = path.join(root, 'packs/BP');
  const manifest = manifestFor('script', 'scripts/main.ts');
  const extensions = ['ts', 'tsx', 'mts', 'cts'];

  await writeFile(path.join(pack, 'scripts/main.ts'), 'export const selected = "ts";');
  await writeFile(path.join(pack, 'scripts/main.tsx'), 'throw new Error("Wrong entry");');

  for (const extension of extensions.slice(1)) {
    const entry = `scripts/entry-${extension}.${extension}`;

    manifest.modules.push(manifestFor('script', entry).modules[0]);
    await writeFile(path.join(pack, entry), `export const selected = ${JSON.stringify(extension)};`);
  }

  await writeFile(path.join(pack, 'manifest.json'), JSON.stringify(manifest));
  const result = await runBuild({ configPath, logger: {} });
  const output = result.outputPaths.behaviorPack;
  const exported = JSON.parse(await readFile(path.join(output, 'manifest.json'), 'utf8'));
  const entries = ['scripts/main.js', 'scripts/entry-tsx.js', 'scripts/entry-mts.js', 'scripts/entry-cts.js'];

  assert.deepEqual(exported.modules.map(module => module.entry), entries);
  assert.doesNotMatch(await readFile(path.join(output, entries[0]), 'utf8'), /Wrong entry/);

  for (const [index, entry] of entries.entries()) {
    await readFile(path.join(output, entry), 'utf8');
    await assert.rejects(readFile(path.join(output, manifest.modules[index].entry)), { code: 'ENOENT' });
  }

  assert.deepEqual(JSON.parse(await readFile(path.join(pack, 'manifest.json'), 'utf8')), manifest);
});

test('manifest entry errors name the authored path, output and collisions', async (t) => {
  const { root, configPath } = await fixture(t);
  const pack = path.join(root, 'packs/BP');
  const options = { configPath, logger: {} };
  const select = entry => writeFile(path.join(pack, 'manifest.json'), JSON.stringify(manifestFor('script', entry)));

  await select('scripts/missing.js');
  await assert.rejects(runBuild(options), /manifest entry scripts\/missing\.js \(output scripts\/missing\.js\) does not exist/);
  await select('scripts/main.txt');
  await assert.rejects(runBuild(options), /main\.txt.*use \.js, \.ts/);
  await select('scripts/../main.ts');
  await assert.rejects(runBuild(options), /main\.ts.*pack-relative path under scripts\//);
  await select('scripts/main.ts');
  await writeFile(path.join(pack, 'scripts/main.ts'), 'export const value = 1;');
  const duplicate = manifestFor('script', 'scripts/main.ts');

  duplicate.modules.push(manifestFor('script', 'scripts/main.tsx').modules[0]);
  await writeFile(path.join(pack, 'manifest.json'), JSON.stringify(duplicate));
  await assert.rejects(runBuild(options), /scripts\/main\.ts and scripts\/main\.tsx share output scripts\/main\.js/);
  await select('scripts/main.ts');
  await writeFile(path.join(pack, 'scripts/main.js'), 'export const value = 2;');
  await assert.rejects(runBuild(options), /output scripts\/main\.js.*collides with authored JavaScript alongside scripts\/main\.ts/);
});

test('a JavaScript entry must exist even when a TypeScript file has the same name', async (t) => {
  const { root, configPath } = await fixture(t);
  const pack = path.join(root, 'packs/BP');

  await writeFile(path.join(pack, 'manifest.json'), JSON.stringify(manifestFor('script', 'scripts/main.js')));
  await writeFile(path.join(pack, 'scripts/main.ts'), 'export const value = 1;');
  await assert.rejects(runBuild({ configPath, logger: {} }), /manifest entry scripts\/main\.js.*does not exist/);
  await writeFile(path.join(pack, 'scripts/main.js'), 'export const value = 2;');
  const result = await runBuild({ configPath, logger: {} });
  const source = await readFile(path.join(result.outputPaths.behaviorPack, 'scripts/main.js'), 'utf8');

  assert.match(source, /value = 2/);
  assert.doesNotMatch(source, /value = 1/);
  assert.equal(JSON.parse(await readFile(path.join(result.outputPaths.behaviorPack, 'manifest.json'), 'utf8')).modules[0].entry, 'scripts/main.js');
});
