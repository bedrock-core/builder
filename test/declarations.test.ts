import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { run, setup } from './fixtures.ts';

async function project(t: TestContext, body: string, extra = '') {
  const root = await setup(t);
  const api = join(root, 'node_modules/@bedrock-core/config');

  await mkdir(api);
  await writeFile(join(api, 'package.json'), JSON.stringify({ type: 'module', exports: { '.': './index.js', './server': './index.js' } }));
  await writeFile(join(api, 'index.js'), 'export function registerConfig(...args) { console.log(args); }');
  await writeFile(join(root, 'config.mts'), `
    import { defineConfig, definePlugin } from '@bedrock-core/builder';
    import { project } from './project.mts';
    const base = project.profiles.default;
    const plugin = definePlugin({
      name: 'declarations',
      configResolved({ packs }) {
        const pack = packs.find(p => p.id === 'gameplay');
        const options = { from: '@bedrock-core/config', imported: 'registerConfig', pack };
        return {
          ${extra}
          buildPack: {
            filter: { kind: 'resource' }, cache: '1',
            async handler() {
              console.error('running discovery');
              const calls = await this.findCalls(options);
              const value = await Promise.all(calls.map(async (call) => {
                const { file, line, column, argumentCount } = call;
                return [file.path, line, column, argumentCount, await call.evaluateArgument(0)];
              }));
              ${body}
              return [{kind: 'json', pack: this.pack.id, path: 'report.json', value}];
            },
          },
        };
      },
    });
    defineConfig({ profiles: { default: { ...base, plugins: [...base.plugins, plugin] } } });
  `);

  return {
    root,
    script: (path: string, source: string) => writeFile(join(root, 'packs/gameplay/scripts', path), source),
    async build(cached = false) {
      const result = run(root, 'build');

      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stderr.includes('running discovery'), !cached, result.stderr);

      return JSON.parse(await readFile(join(root, 'dist/resources/report.json'), 'utf8'));
    },
  };
}

test('finds imported bindings from linked script entries and reads only the requested argument', async (t) => {
  const { build, script } = await project(t, `
    if ((await this.findCalls({ ...options, pack: this.pack })).length) throw Error('resource has no entries');
    const [first] = await this.findCalls(options);
    if (!first.file.absolutePath.endsWith('main.ts')) throw Error('wrong path');
    await first.evaluateArgument(1).then(() => { throw Error('evaluated callback'); }, () => {});
  `);

  await script('main.ts', [
    'import { registerConfig as declare } from \'@bedrock-core/config\';',
    'import { registerConfig } from \'@bedrock-core/config/server\';',
    'import \'./feature\';',
    'import type { Other } from \'./unused\';',
    'function local(declare) { declare(\'shadow\'); }',
    'registerConfig(\'server\');',
    'throw Error(\'must never execute\');',
    'start({ config: declare({ enabled: true }, () => 1) });',
  ].join('\n'));
  await script('unused.ts', 'import { registerConfig } from \'@bedrock-core/config\'; registerConfig(\'unreachable\');');
  await script('feature.ts', [
    'import * as config from \'@bedrock-core/config\';',
    'import { preset as base } from \'./presets\';',
    'import values from \'./values.json\';',
    'const tags = [\'one\', ...values.tags] as const;',
    'const schema = { ...base, tags, name: `test-${tags[1]}` } satisfies object;',
    'config.registerConfig(schema);',
  ].join('\n'));
  await script('values.json', '{"tags":["two"]}');
  await script('presets.ts', 'export { options as preset } from \'./defaults\';');
  await script('defaults.ts', 'export const options = { limit: -3, nested: null };');
  const expected = [
    ['scripts/main.ts', 8, 17, 2, { enabled: true }],
    ['scripts/feature.ts', 6, 1, 1, { limit: -3, nested: null, tags: ['one', 'two'], name: 'test-two' }],
  ];

  assert.deepEqual(await build(), expected);
  assert.deepEqual(await build(true), expected);
  await script('defaults.ts', 'export const options = { limit: 9 };');
  assert.deepEqual(await build(), [expected[0], ['scripts/feature.ts', 6, 1, 1, { limit: 9, tags: ['one', 'two'], name: 'test-two' }]]);
});

test('observes empty results, transformFile output and new matching calls', async (t) => {
  const { build, script } = await project(t, '', `
    transformFile: {
      filter: { id: 'scripts/sub.ts' },
      handler(code) { return code.replace('SOURCE', 'TRANSFORMED'); },
    },
  `);

  await script('main.ts', 'import \'./sub\';');
  await script('sub.ts', 'export const x = 1;');
  assert.deepEqual(await build(), []);
  assert.deepEqual(await build(true), []);
  await script('sub.ts', 'import { registerConfig } from \'@bedrock-core/config\';\nregisterConfig(\'SOURCE\');');
  assert.deepEqual(await build(), [['scripts/sub.ts', 2, 1, 1, 'TRANSFORMED']]);
});

test('reports source location for dynamic arguments', async (t) => {
  const { root, script } = await project(t, '');

  await script('main.ts', 'import { registerConfig } from \'@bedrock-core/config\';\nregisterConfig(getSchema());');
  const result = run(root, 'build');

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /main\.ts:2:1: Cannot evaluate argument 0 of registerConfig/);
});

test('follows TypeScript paths and invalidates changes to module resolution', async (t) => {
  const { root, script, build } = await project(t, '');
  const config = (name: string) => writeFile(join(root, 'tsconfig.json'), JSON.stringify({
    compilerOptions: { paths: { '@settings': ['./packs/gameplay/scripts/' + name] } },
  }));

  await script('main.ts', 'import { registerConfig } from \'@bedrock-core/config\';\nimport value from \'@settings\';\nregisterConfig(value);');
  await script('first.ts', 'export default \'first\';');
  await script('second.ts', 'export default \'second\';');
  await config('first');
  assert.deepEqual(await build(), [['scripts/main.ts', 3, 1, 1, 'first']]);
  assert.deepEqual(await build(true), [['scripts/main.ts', 3, 1, 1, 'first']]);
  await config('second');
  assert.deepEqual(await build(), [['scripts/main.ts', 3, 1, 1, 'second']]);
});

test('rejects discovery across unrelated packs', async (t) => {
  const { root } = await project(t, '');
  const file = join(root, 'packs/gameplay/manifest.json');
  const manifest = JSON.parse(await readFile(file, 'utf8'));

  manifest.dependencies = manifest.dependencies.filter((entry: { uuid?: string }) => !entry.uuid);
  await writeFile(file, JSON.stringify(manifest));
  const result = run(root, 'build');

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /findCalls requires the current pack or a directly linked pack: gameplay/);
});
