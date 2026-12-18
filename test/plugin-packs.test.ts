import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { isBehaviorPack, isResourcePack } from '../src/index.ts';
import { run, setup } from './fixtures.ts';

test('matches behavior and resource packs by their resolved manifest module types', () => {
  for (const moduleTypes of [['data'], ['script'], ['data', 'script']]) {
    assert.equal(isBehaviorPack({ moduleTypes }), true);
    assert.equal(isResourcePack({ moduleTypes }), false);
  }

  assert.equal(isBehaviorPack({ moduleTypes: ['resources'] }), false);
  assert.equal(isResourcePack({ moduleTypes: ['resources'] }), true);
  assert.equal(isBehaviorPack({ moduleTypes: [] }), false);
  assert.equal(isResourcePack({ moduleTypes: [] }), false);
});

test('each profile builds its own packs and runs its own eligible plugin hooks', async (t) => {
  const root = await setup(t);
  const config = join(root, 'config.mts');
  const dependency = join(root, 'plugin-dependencies');

  await mkdir(dependency);
  await writeFile(join(dependency, 'marker.mts'), `
    export default {
      name: 'marker',
      when: pack => pack.moduleTypes.includes('resources'),
      buildPack(pack) {
        return [{ kind: 'json', pack: pack.id, path: 'marker.json', value: { owner: pack.id } }];
      },
    };
  `);
  await writeFile(join(root, 'packs/gameplay/scripts/main.ts'), 'export const title = "Audit entry";');
  const plugin = `
    const audit = definePlugin({
      name: 'audit',
      when: pack => isBehaviorPack(pack) && pack.dependencies.includes('resources'),
      buildPack: {
        when: pack => pack.moduleTypes.includes('script'),
        handler(pack) {
          return [{ kind: 'json', pack: pack.id, path: 'audit.json', value: { owner: pack.id } }];
        },
      },
      transform: { filter: { kind: 'resource', id: '**/*.ts' }, handler() { throw new Error('ineligible module rule'); } },
      rolldown: { plugin: { name: 'selected-runtime' }, filter: { kind: 'behavior' } },
      finalize(context) {
        context.replaceJson(context.pack.id, 'audit.json', { owner: context.pack.id, finalized: true });
      },
      async validatePack({ pack, directory }) {
        const value = JSON.parse(await readFile(join(directory, 'audit.json'), 'utf8'));
        if (value.owner !== pack.id || !value.finalized) throw new Error('wrong staged pack');
      },
    });
    const disabled = definePlugin({ name: 'disabled', when: () => false, configResolved() { throw new Error('unexpected setup'); } });
  `;

  await writeFile(config, [
    'import { readFile } from \'node:fs/promises\';',
    'import { join } from \'node:path\';',
    'import { defineConfig, definePlugin, isBehaviorPack, isResourcePack } from \'@bedrock-core/builder\';',
    'import { project } from \'./project.mts\';',
    'import marker from \'./plugin-dependencies/marker.mts\';',
    plugin,
    `
      const { gameplay, resources } = project.profiles.default.packs;
      defineConfig({
        defaultProfile: 'audit',
        profiles: {
          audit: { packs: { gameplay, resources }, plugins: [audit, disabled, marker] },
          resources: { packs: { resources: { ...resources, output: 'dist/alternate' } }, plugins: [audit] },
        },
      });
    `,
  ].join('\n'));

  const plan = run(root, 'plan');

  assert.equal(plan.status, 0, plan.stderr);
  assert.doesNotMatch(plan.stderr, /skipped incompatible pack/);
  const { packs } = JSON.parse(plan.stdout);

  type PlannedPack = { id: string; fileRules: { plugin: string }[]; validation: string[]; finalizers: string[]; compilerHooks: { name: string }[]; moduleRules: { name: string }[] };
  const byId = new Map<string, PlannedPack>(packs.map((pack: PlannedPack) => [pack.id, pack]));

  assert.deepEqual(byId.get('resources')?.fileRules.map(rule => rule.plugin), ['marker']);
  assert.deepEqual(byId.get('gameplay')?.fileRules.map(rule => rule.plugin), ['audit']);
  assert.deepEqual(byId.get('gameplay')?.validation, ['audit']);
  assert.deepEqual(byId.get('gameplay')?.finalizers, ['audit']);
  assert.deepEqual(byId.get('gameplay')?.compilerHooks.map(hook => hook.name), ['selected-runtime']);
  assert.ok(byId.get('gameplay')?.moduleRules.every(rule => !rule.name.startsWith('audit:')));

  assert.deepEqual([...byId.keys()], ['gameplay', 'resources']);
  const other = run(root, 'plan', '--profile', 'resources');

  assert.equal(other.status, 0, other.stderr);
  assert.deepEqual(JSON.parse(other.stdout).packs.map((pack: PlannedPack) => pack.id), ['resources']);
  assert.doesNotMatch(other.stdout, /"audit"/);

  const result = run(root, 'build');

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(await readFile(join(root, 'dist/gameplay/audit.json'), 'utf8')), { owner: 'gameplay', finalized: true });
  assert.deepEqual(JSON.parse(await readFile(join(root, 'dist/resources/marker.json'), 'utf8')), { owner: 'resources' });
  const gameplay = await import(pathToFileURL(join(root, 'dist/gameplay/scripts/main.js')).href);

  assert.equal(gameplay.title, 'Audit entry');
  await assert.rejects(readFile(join(root, 'dist/alternate/manifest.json')), { code: 'ENOENT' });
});

test('validates explicit dependencies per eligible pack before resolving plugins', async (t) => {
  const root = await setup(t);
  const config = join(root, 'config.mts');

  const check = async (plugins: string) => {
    await writeFile(config, `
      import { defineConfig, isResourcePack, isBehaviorPack } from '@bedrock-core/builder';
      import { project } from './project.mts';

      const base = { when: isResourcePack, configResolved() {} };
      const guides = { ...base, name: 'guides', requires: { after: ['ui'] } };
      const ui = { ...base, name: 'ui', requires: { before: ['i18n'] } };
      const i18n = { ...base, name: 'i18n' };
      const other = { ...ui, when: isBehaviorPack, requires: undefined };
      const guard = { name: 'guard', configResolved() { throw new Error('setup ran before validation'); } };
      defineConfig({ profiles: { default: { packs: project.profiles.default.packs, plugins: [${plugins}] } } });
    `);

    return run(root, 'plan');
  };

  const valid = await check('i18n, other, guides, ui');

  assert.equal(valid.status, 0, valid.stderr);

  for (const [plugins, message] of [
    ['guard, guides, other', /pack resources: Import ui and place it after guides/],
    ['guard, i18n, ui, guides', /Move ui .* after guides/],
    ['guard, ui, i18n', /Move i18n .* before ui/],
    ['guard, guides, ui, ui', /single ui plugin, found 2/],
    ['guard, { ...guides, requires: [{ name: "ui", module: "unavailable" }] }', /Invalid requirements for guides/],
  ] as const) {
    const result = await check(plugins);

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, message);
    assert.doesNotMatch(result.stderr, /setup ran before validation/);
  }
});

test('rejects eligibility predicates in project plugin configuration', async (t) => {
  const root = await setup(t);
  const config = join(root, 'config.mts');
  const packs = {
    gameplay: { input: 'packs/gameplay', output: 'dist/gameplay' },
    resources: { input: 'packs/resources', output: 'dist/resources' },
  };
  const project = { profiles: { default: { packs, plugins: [{ module: './rules.mts', when: 'behavior' }] } } };

  await writeFile(config, `import { defineConfig } from '@bedrock-core/builder';\ndefineConfig(${JSON.stringify(project)});`);
  const result = run(root, 'plan', '--config', 'config.mts');

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Import each plugin/);

  await writeFile(config, `
    import { defineConfig } from '@bedrock-core/builder';
    defineConfig({ profiles: { default: {
      packs: ${JSON.stringify(packs)},
      plugins: [{ plugin: { name: 'example', configResolved() {} }, when: () => true }],
    } } });
  `);
  const ts = run(root, 'plan', '--config', 'config.mts');

  assert.notEqual(ts.status, 0);
  assert.match(ts.stderr, /Plugin eligibility is defined by the plugin/);

  await writeFile(config, `
    import { defineConfig } from '@bedrock-core/builder';
    defineConfig({ profiles: { default: {
      packs: ${JSON.stringify(packs)},
      plugins: [{ name: 'invalid', when: 'behavior', configResolved() {} }],
    } } });
  `);
  const string = run(root, 'plan', '--config', 'config.mts');

  assert.notEqual(string.status, 0);
  assert.match(string.stderr, /Pack condition must be a function for plugin invalid/);
});
