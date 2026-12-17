import assert from 'node:assert/strict';
import { readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { run, setup } from './fixtures.ts';

async function configure(root: string, plugins: string) {
  await writeFile(join(root, 'config.mts'), `
    import { defineConfig, definePlugin } from '@bedrock-core/builder';
    const calls = [];
    defineConfig({ profiles: { default: {
      packs: { resources: { input: 'packs/resources', output: 'dist/resources' } },
      plugins: [${plugins}],
    } } });
  `);
}

test('orders pack hooks by priority, plugin and declaration and filters their source sets', async (t) => {
  const root = await setup(t);

  await writeFile(join(root, 'packs/resources/extra.lang'), 'hello=Hi');
  await writeFile(join(root, 'packs/resources/private.txt'), 'private');
  await writeFile(join(root, 'packs/resources/public.txt'), 'public');
  await configure(root, `
    definePlugin({ name: 'first', buildPack: [
      { order: 'post', handler(pack) {
        return [{ kind: 'json', pack: pack.id, path: 'report.json', value: calls }];
      } },
      { filter: { kind: 'resource', id: { include: '**/*.lang', exclude: /^extra/ } },
        async handler() { calls.push(this.files.map(file => file.path)); } },
      { filter: { id: 'missing/**' }, handler() { throw new Error('unmatched'); } },
      { filter: { id: [] }, handler() { throw new Error('empty include'); } },
      { filter: { id: /en_US/y }, handler() { throw new Error('sticky suffix'); } },
      { filter: { kind: 'behavior' }, handler() { throw new Error('wrong pack'); } },
      { order: null, handler() { calls.push('normal'); } },
    ] }),
    { name: 'second', buildPack(pack) {
      calls.push(pack.id);
      this.consume(this.files.filter(file => file.path === 'private.txt').map(file => file.absolutePath));
    } },
    { name: 'early', buildPack: { order: 'pre', handler() { calls.push('early'); } } }
  `);
  const plan = run(root, 'plan');

  assert.equal(plan.status, 0, plan.stderr);
  assert.deepEqual(JSON.parse(plan.stdout).graph.jobs.filter((job: { hook: string }) => job.hook === 'buildPack')
    .map((job: { order: string | null }) => job.order), ['pre', null, null, null, 'post']);
  await assert.rejects(stat(join(root, 'dist')), { code: 'ENOENT' });
  const result = run(root, 'build');

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(await readFile(join(root, 'dist/resources/report.json'), 'utf8')),
    ['early', ['texts/en_US.lang'], 'normal', 'resources']);
  await assert.rejects(stat(join(root, 'dist/resources/private.txt')), { code: 'ENOENT' });
  assert.equal(await readFile(join(root, 'dist/resources/public.txt'), 'utf8'), 'public');
});

test('rejects malformed artifact declarations during planning', async (t) => {
  const root = await setup(t);

  for (const artifacts of ['{ produce: [\'asset\'] }', '() => ({ imports: \'asset\' })', '{ imports: [\'\'] }']) {
    await configure(root, `{ name: 'invalid', buildPack: { artifacts: ${artifacts}, handler() {} } }`);
    const result = run(root, 'plan');

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Invalid buildPack artifacts for invalid/);
  }
});

test('rejects a late contribution even if the configured dependency order is valid', async (t) => {
  const root = await setup(t);

  await configure(root, `
    { name: 'guides', requires: { after: ['ui'] }, buildPack: {
      artifacts: { produces: ['screens:guide'] }, handler() { throw new Error('executed'); }
    } },
    { name: 'ui', buildPack: {
      order: 'pre', artifacts: { importPrefixes: ['screens:'] }, handler() { throw new Error('executed'); }
    } }
  `);
  const rejected = run(root, 'plan');

  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /screens:guide.*guides.*normal.*before.*ui.*pre.*priorities/);
  await assert.rejects(stat(join(root, 'dist')), { code: 'ENOENT' });
});

test('collects dynamic artifacts in producer order and invalidates a cached consumer on membership changes', async (t) => {
  const root = await setup(t);
  const extras = join(root, 'packs/resources/extras.txt');

  await configure(root, `
    { name: 'source', buildPack: {
      artifacts: pack => ({ producesPrefixes: ['screens:' + pack.id + ':'] }),
      handler(pack) {
        return this.files.filter(file => file.path.endsWith('.txt')).map(file => ({
          kind: 'intermediate', id: 'screens:' + pack.id + ':' + file.path, value: file.path
        }));
      },
    } },
    { name: 'constant', buildPack: {
      artifacts: { produces: ['screens:base'] },
      handler() { return [{ kind: 'intermediate', id: 'screens:base', value: 'base' }]; }
    } },
    { name: 'consumer', buildPack: {
      filter: { id: 'texts/**' }, cache: 'screens',
      artifacts: { importPrefixes: ['screens:'], imports: ['optional'] },
      handler(pack) {
        return [{ kind: 'json', pack: pack.id, path: 'screens.json',
          value: this.importedArtifacts.map(id => this.readArtifact(id)) }];
      }
    } }
  `);

  const build = async () => {
    const result = run(root, 'build');

    assert.equal(result.status, 0, result.stderr);

    return JSON.parse(await readFile(join(root, 'dist/resources/screens.json'), 'utf8'));
  };

  assert.deepEqual(await build(), ['base']);
  await writeFile(extras, 'extra');
  assert.deepEqual(await build(), ['extras.txt', 'base']);
  await unlink(extras);
  assert.deepEqual(await build(), ['base']);
});

test('calls a pack hook with no authored files and enforces declared reads and writes', async (t) => {
  const root = await setup(t);

  await unlink(join(root, 'packs/resources/texts/en_US.lang'));

  for (const [body, expected] of [
    ['this.readArtifact(\'never\', { optional: true });', /reads undeclared artifact never/],
    ['return [{ kind: \'intermediate\', id: \'never\', value: 1 }];', /emitted undeclared artifact never/],
  ] as const) {
    await configure(root, `
      { name: 'empty', buildPack() {
        if (this.files.length) throw new Error('Expected only the manifest');
        ${body}
      } }
    `);
    const result = run(root, 'build');

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, expected);
  }
});
