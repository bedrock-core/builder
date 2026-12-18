import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { run, setup } from './fixtures.ts';

async function configure(root: string, plugins: string) {
  await writeFile(join(root, 'config.mts'), `
    import { defineConfig } from '@bedrock-core/builder';
    import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    const log = line => appendFileSync(new URL('./calls', import.meta.url), line + ' ');
    const barrier = Promise.withResolvers();
    defineConfig({ profiles: { default: {
      concurrency: 2,
      packs: {
        gameplay: { input: 'packs/gameplay', output: 'dist/gameplay' },
        resources: { input: 'packs/resources', output: 'dist/resources' },
      },
      plugins: [${plugins}],
    } } });
  `);
}

test('runs the ordered lifecycle and commits the generated pack before writePack', async (t) => {
  const root = await setup(t);

  await writeFile(join(root, 'packs/gameplay/scripts/main.ts'), 'export const value = 5;');
  await writeFile(join(root, 'packs/resources/message.txt'), 'a');
  await configure(root, `
    { name: 'disabled', filter: { kind: 'resource', id: 'missing/**' }, requires: { after: ['never'] },
      configResolved() { throw new Error('ineligible'); } },
    { name: 'write', filter: { kind: 'resource', id: '**/*.txt' },
      configResolved() {
        log(this.selectedPacks.map(pack => pack.id).join(','));
        return { buildStart: { order: 'pre', async handler() {
          log('start'); await barrier.promise; log('ready');
        } } };
      },
      buildStart() { log('wake'); barrier.resolve(); },
      transformFile: [
        { filter: { id: '*.txt' }, handler(text) { return text + 'c'; } },
        { filter: { id: /message/ }, order: 'pre', handler(text) { return text + 'b'; } },
        { filter: { kind: 'behavior' }, handler() { throw new Error('wrong kind'); } },
      ],
      buildPack: { filter: { id: '*.txt' }, async handler(pack) {
        log(await this.readText(this.files[0]));
        return [{ kind: 'text', pack: pack.id, path: 'scratch.txt', content: 'scratch' }];
      } },
      finalize() { log('finalize'); },
      buildEnd(error) { log(error ? 'error' : 'end'); },
      generatePack: [
        async function (out) {
          out.remove('scratch.txt');
          out.emit('extra.txt', 'x');
          out.replace('message.txt', (await out.read('message.txt')).toString() + 'd');
        },
        async function (out) {
          if (out.files.includes('scratch.txt')) throw new Error('removed file');
          log((await out.read('message.txt')).toString());
        },
      ],
      validatePack({ directory }) { log(readFileSync(join(directory, 'extra.txt'), 'utf8')); },
      validatePackSet({ packs }) { log('set' + packs.length); },
      writePack({ directory }) { log('write-' + readFileSync(join(directory, 'message.txt'), 'utf8')); },
      closeBuilder() { log('cleanup'); },
    }
  `);
  const planning = run(root, 'plan');

  assert.equal(planning.status, 0, planning.stderr);
  const plan = JSON.parse(planning.stdout);

  assert.deepEqual(plan.hooks.buildStart, [{ plugin: 'write', order: 'pre' }, { plugin: 'write', order: null }]);
  assert.deepEqual(plan.packs.find((pack: { id: string }) => pack.id === 'resources').transformFile, [
    { plugin: 'write', order: 'pre', files: ['message.txt'] },
    { plugin: 'write', order: null, files: ['message.txt'] },
  ]);
  assert.equal((await readFile(join(root, 'calls'), 'utf8')).trim(), 'resources cleanup');
  await writeFile(join(root, 'calls'), '');
  const result = run(root, 'build');

  assert.equal(result.status, 0, result.stderr);
  assert.equal((await readFile(join(root, 'calls'), 'utf8')).trim(),
    'resources start wake ready abc finalize end abcd x set1 write-abcd cleanup');
  assert.equal(await readFile(join(root, 'packs/resources/message.txt'), 'utf8'), 'a');
});

test('delegates first results and sequential code filters to the runtime module graph', async (t) => {
  const root = await setup(t);

  await writeFile(join(root, 'packs/gameplay/scripts/main.ts'), 'export { value } from "example";');
  await writeFile(join(root, 'packs/resources/input.json'), '{"value":"raw"}');
  await configure(root, `
    { name: 'first', filter: { kind: 'behavior' },
      resolveId: [
        { filter: { id: /^example$/ }, handler() { return null; } },
        { filter: { id: /^example$/ }, async handler() { return 'demo-id'; } },
        { filter: { id: /^example$/ }, handler() { throw new Error('second resolve'); } },
      ],
      load: [
        { filter: { id: /^demo-id$/ }, handler() { return { code: 'export const value = "original";', moduleType: 'js' }; } },
        { filter: { id: /^demo-id$/ }, handler() { throw new Error('second load'); } },
      ],
      transform: [
        { filter: { id: /^demo-id$/, moduleType: 'js' }, handler(code) { return code.replace('original', 'step-one'); } },
        { filter: { target: 'build-time' }, handler() { throw new Error('wrong target'); } },
      ],
    },
    { name: 'embedded', rolldown: { plugin: { name: 'middle',
      transform(code) { return code.replace('step-one', 'step-two'); } } } },
    { name: 'last',
      transformFile: { filter: { kind: 'resource', id: 'input.json' }, handler(text) { return text.replace('raw', 'finished'); } },
      transform: { filter: { code: /step-two/ }, async handler(code, id, context) {
        const { value } = await context.readJson('../resources/input.json');
        return code.replace('step-two', context.pack.id + '-' + value);
      } },
    }
  `);
  const result = run(root, 'build');

  assert.equal(result.status, 0, result.stderr);
  assert.match(await readFile(join(root, 'dist/gameplay/scripts/main.js'), 'utf8'), /gameplay-finished/);
});

test('awaits failed groups, calls buildEnd once and keeps the published snapshot on validation failure', async (t) => {
  const root = await setup(t);
  const calls = join(root, 'calls');

  await writeFile(join(root, 'packs/gameplay/scripts/main.ts'), 'export const value = 1;');
  await configure(root, '{ name: \'initial\', buildStart() {} }');
  assert.equal(run(root, 'build').status, 0);
  await writeFile(join(root, 'packs/gameplay/scripts/main.ts'), 'export const value = 2;');

  for (const [hook, expected] of [
    ['buildStart: [() => { throw Error(\'failed\'); }, async () => { await new Promise(resolve => setTimeout(resolve, 20)); log(\'settled\'); }]', 'settled error close'],
    ['validatePack({ directory }) { writeFileSync(join(directory, \'extra.txt\'), \'unexpected\'); }', 'end close'],
    ['validatePackSet({ directory }) { writeFileSync(join(directory, \'gameplay/scripts/main.js\'), \'changed\'); }', 'end close'],
    ['validatePackSet() { throw Error(\'failed\'); }', 'end close'],
    ['generatePack() { this.emit(\'manifest.json\', \'bad\'); }', 'end close'],
  ]) {
    await writeFile(calls, '');
    await configure(root, `{ name: 'failure', ${hook},
      buildEnd(error) { log(error ? 'error' : 'end'); },
      writePack() { log('published'); }, closeBuilder() { log('close'); }
    }`);
    const result = run(root, 'build');

    assert.notEqual(result.status, 0);

    if (hook.includes('writeFileSync')) {
      assert.match(result.stderr, /Validation changed staged output/);
    }

    assert.equal((await readFile(calls, 'utf8')).trim(), expected);
    assert.match(await readFile(join(root, 'dist/gameplay/scripts/main.js'), 'utf8'), /value = 1/);
  }
});

test('keeps host module checks ahead of pre resolvers', async (t) => {
  const root = await setup(t);

  await writeFile(join(root, 'packs/gameplay/scripts/main.ts'), 'import "node:fs";');
  await configure(root, `{ name: 'early', resolveId: { order: 'pre', handler(id) {
    return id === 'node:fs' ? { id, external: true } : null;
  } } }`);
  const result = run(root, 'build');

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Node built-in cannot run in Minecraft/);
});

test('reports post-commit failures without rolling back published packs', async (t) => {
  const root = await setup(t);

  await writeFile(join(root, 'packs/gameplay/scripts/main.ts'), 'export const value = 7;');
  await configure(root, `{ name: 'observer', filter: { kind: 'behavior' },
    writePack() { throw Error('observer'); }, closeBuilder() { log('closed'); } }`);
  const result = run(root, 'build');

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Packs were published, but writePack failed/);
  assert.match(await readFile(join(root, 'dist/gameplay/scripts/main.js'), 'utf8'), /value = 7/);
  assert.equal((await readFile(join(root, 'calls'), 'utf8')).trim(), 'closed');
});

test('isolates cached values for separate handlers of one plugin', async (t) => {
  const root = await setup(t);

  await writeFile(join(root, 'packs/gameplay/scripts/main.ts'), 'export const value = 5;');
  await configure(root, `{ name: 'cache', filter: { kind: 'resource' },
    finalize: ['a','b'].map(value => async function () {
      log(await this.reuse('same', () => value));
    }),
    validatePack: ['c','d'].map(value => async function () {
      log(await this.reuse('same', async () => value));
    }),
  }`);

  for (let i = 0; i < 2; i++) {
    await writeFile(join(root, 'calls'), '');
    const result = run(root, 'build');

    assert.equal(result.status, 0, result.stderr);
    const calls = (await readFile(join(root, 'calls'), 'utf8')).trim().split(' ');

    assert.deepEqual(calls.slice(0, 2), ['a', 'b']);
    assert.deepEqual(calls.slice(2).sort(), ['c', 'd']);
  }
});

test('rejects invalid module hook filters during planning', async (t) => {
  const root = await setup(t);

  for (const [hook, filter] of [
    ['resolveId', '{ id: \'plain\' }'],
    ['load', '{ code: \'text\' }'],
    ['transform', '{ moduleType: [] }'],
  ]) {
    await configure(root, `{ name: 'invalid', ${hook}: { filter: ${filter}, handler() {} } }`);
    const result = run(root, 'plan');

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, new RegExp('invalid\\.' + hook));
  }
});
