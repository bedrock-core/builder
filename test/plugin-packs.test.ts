import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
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

test('warns for explicitly selected incompatible packs and scopes all plugin hooks', async (t) => {
  const root = await setup(t, 'library-ui');
  const config = join(root, 'config.mts');
  const original = await readFile(config, 'utf8');
  const automatic = run(root, 'plan');

  assert.equal(automatic.status, 0, automatic.stderr);
  assert.doesNotMatch(automatic.stderr, /skipped incompatible pack/);
  const plugin = `
    const audit = definePlugin({
      name: 'audit',
      when: pack => isBehaviorPack(pack) && pack.dependencies.includes('shop_ui'),
      setup(api) {
        api.file({
          when: pack => pack.moduleTypes.includes('script'),
          include: 'manifest.*', readManifests: true, consume: false,
          transform(_file, { pack }) {
            return [{ kind: 'json', pack: pack.id, path: 'audit.json', value: { owner: pack.id } }];
          },
        });
        api.module({ when: isResourcePack, include: '**/*.ts', transform() { throw new Error('ineligible module rule'); } });
        api.rolldown({ name: 'selected-runtime' }, { when: isBehaviorPack });
        api.finalize(context => {
          context.replaceJson(context.pack.id, 'audit.json', { owner: context.pack.id, finalized: true });
        });
        api.validate(async ({ pack, directory }) => {
          const value = JSON.parse(await readFile(join(directory, 'audit.json'), 'utf8'));
          if (value.owner !== pack.id || !value.finalized) throw new Error('wrong staged pack');
        });
      },
    });
    const disabled = definePlugin({ name: 'disabled', when: isResourcePack, setup() { throw new Error('unexpected setup'); } });
  `;

  await writeFile(config, original
    .replace('import { defineConfig }', 'import { apply, defineConfig, definePlugin, isBehaviorPack, isResourcePack }')
    .replace('export default', 'import { readFile } from \'node:fs/promises\';\nimport { join } from \'node:path\';\n' + plugin + 'export default')
    .replace('[ui()]', `[
      apply(ui(), { packs: ['shop_ui', 'lodge'] }),
      apply(audit, { packs: ['shop', 'shop_ui', 'lodge'] }),
      apply(disabled, { packs: ['shop'] }),
    ]`));
  await writeFile(join(root, 'packs/lodge/BP/scripts/main.ts'), 'export const plainScript = true;');

  const plan = run(root, 'plan');

  assert.equal(plan.status, 0, plan.stderr);
  assert.match(plan.stderr, /Plugin "ui" skipped incompatible pack "lodge"/);
  assert.match(plan.stderr, /Plugin "audit" skipped incompatible pack "shop_ui"/);
  assert.match(plan.stderr, /Plugin "audit" skipped incompatible pack "lodge"/);
  assert.match(plan.stderr, /Plugin "disabled" skipped incompatible pack "shop"/);
  assert.doesNotMatch(plan.stderr, /Plugin "ui" skipped incompatible pack "shop"/);
  const { packs } = JSON.parse(plan.stdout);

  type PlannedPack = { id: string; fileRules: { plugin: string }[]; validation: string[]; finalizers: string[]; compilerHooks: { name: string }[]; moduleRules: { name: string }[] };
  const byId = new Map<string, PlannedPack>(packs.map((pack: PlannedPack) => [pack.id, pack]));

  assert.deepEqual(byId.get('shop_ui')?.fileRules.map(rule => rule.plugin), ['ui', 'i18n']);
  assert.deepEqual(byId.get('shop')?.fileRules.map(rule => rule.plugin), ['audit']);
  assert.deepEqual(byId.get('shop')?.validation, ['audit']);
  assert.deepEqual(byId.get('shop')?.finalizers, ['audit']);
  assert.deepEqual(byId.get('shop')?.compilerHooks.map(hook => hook.name), ['ui-navigation', 'selected-runtime']);
  assert.ok(byId.get('shop')?.moduleRules.every(rule => !rule.name.startsWith('audit:')));

  for (const id of ['lodge', 'lodge_ui']) {
    assert.deepEqual(byId.get(id)?.fileRules, []);
    assert.deepEqual(byId.get(id)?.validation, []);
    assert.deepEqual(byId.get(id)?.compilerHooks, []);
  }

  const result = run(root, 'build');

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /Plugin "ui" skipped incompatible pack "lodge"/);
  assert.deepEqual(JSON.parse(await readFile(join(root, 'dist/shop/audit.json'), 'utf8')), { owner: 'shop', finalized: true });
  const shop = await import(pathToFileURL(join(root, 'dist/shop/scripts/main.js')).href);

  assert.deepEqual(shop.title, { translate: 'shop.field.menu.title' });
  assert.match(await readFile(join(root, 'dist/lodge/scripts/main.js'), 'utf8'), /plainScript/);
  await assert.rejects(readFile(join(root, 'dist/lodge/audit.json')), { code: 'ENOENT' });
  await assert.rejects(readFile(join(root, 'dist/lodge_ui/ui/_ui_defs.json')), { code: 'ENOENT' });
});

test('rejects eligibility predicates in project plugin configuration', async (t) => {
  const root = await setup(t);
  const config = join(root, 'config.mts');
  const packs = { gameplay: 'packs/gameplay', resources: 'packs/resources' };
  const project = { packs, plugins: [{ module: './rules.mts', when: 'behavior' }] };

  await writeFile(config, 'export default ' + JSON.stringify(project));
  const result = run(root, 'plan', '--config', 'config.mts');

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Plugin eligibility is defined by the plugin/);

  await writeFile(config, `
    export default {
      packs: ${JSON.stringify(packs)},
      plugins: [{ plugin: { name: 'example', setup() {} }, when: () => true }],
    };
  `);
  const ts = run(root, 'plan', '--config', 'config.mts');

  assert.notEqual(ts.status, 0);
  assert.match(ts.stderr, /Plugin eligibility is defined by the plugin/);

  await writeFile(config, `
    export default {
      packs: ${JSON.stringify(packs)},
      plugins: [{ name: 'invalid', when: 'behavior', setup() {} }],
    };
  `);
  const string = run(root, 'plan', '--config', 'config.mts');

  assert.notEqual(string.status, 0);
  assert.match(string.stderr, /Pack condition must be a function for plugin invalid/);
});
