import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { build, SupersededBuild } from '../src/build.ts';
import { run, setup } from './fixtures.ts';

test('deploys validated packs to relative and absolute destinations and adopts matching legacy packs', async (t) => {
  const root = await setup(t);
  const external = await mkdtemp(join(tmpdir(), 'bedrock-core-builder-deploy-test-'));

  t.after(() => rm(external, { recursive: true, force: true }));
  const behavior = join(external, 'gameplay');
  const resources = join(root, 'build/resources/resources');
  const neighbor = join(external, 'other-pack.txt');
  const existing = JSON.parse(await readFile(join(root, 'packs/gameplay/manifest.json'), 'utf8'));

  await mkdir(behavior);
  await writeFile(join(behavior, 'manifest.json'), JSON.stringify(existing));
  await writeFile(join(behavior, 'stale.txt'), 'legacy output');
  await writeFile(join(external, '.bedrock-core-builder-gameplay.lock'), '');
  await writeFile(neighbor, 'unrelated pack');
  await writeFile(join(root, 'deploy.mts'), `
    import { defineConfig } from '@bedrock-core/builder';
    import { project as config } from './project.mts';
    defineConfig({ ...config, profiles: { deploy: {
      ...config.profiles.deploy,
      packs: {
        ...config.profiles.deploy.packs,
        gameplay: { ...config.profiles.deploy.packs.gameplay, output: ${JSON.stringify(behavior)}, scripts: { sourcemap: true } },
      },
    } } });
  `);

  const args = ['--config', 'deploy.mts', '--profile', 'deploy'];
  const planned = run(root, 'plan', ...args);

  assert.equal(planned.status, 0, planned.stderr);
  assert.deepEqual(JSON.parse(planned.stdout).packs.map(({ output }: { output: string }) => output), [behavior, resources]);
  await assert.rejects(stat(resources), { code: 'ENOENT' });

  const built = run(root, 'build', ...args);

  assert.equal(built.status, 0, built.stderr);
  assert.deepEqual(JSON.parse(built.stdout).packOutputs, { gameplay: behavior, resources });
  assert.equal(await readFile(neighbor, 'utf8'), 'unrelated pack');
  assert.deepEqual((await readdir(external)).sort(), ['gameplay', 'other-pack.txt']);
  assert.deepEqual(await readdir(join(root, 'build/resources')), ['resources']);
  await assert.rejects(stat(join(behavior, 'stale.txt')), { code: 'ENOENT' });
  await assert.rejects(stat(join(root, 'dist')), { code: 'ENOENT' });
  assert.match(await readFile(join(behavior, 'scripts/main.js'), 'utf8'), /compiled by the runtime hook/);
  assert.equal(await readFile(join(resources, 'data/info.json'), 'utf8'), '{"message":"template: pack-data"}');
  const scriptDir = join(behavior, 'scripts');
  const map = JSON.parse(await readFile(join(scriptDir, 'main.js.map'), 'utf8'));

  assert.ok(map.sources.some((source: string) =>
    resolve(scriptDir, map.sourceRoot ?? '', source) === join(root, 'packs/gameplay/scripts/main.ts')));
});

test('refuses to replace a different pack and keeps each pack at its exact output', async (t) => {
  const root = await setup(t);
  const destination = join(root, 'target');
  const otherPack = await readFile(join(root, 'packs/resources/manifest.json'), 'utf8');
  const config = join(root, 'deploy.mts');

  await writeFile(config, `
    import { defineConfig } from '@bedrock-core/builder';
    import { project as config } from './project.mts';
    const base = config.profiles.default;
    defineConfig({ profiles: { default: { ...base, packs: {
      ...base.packs, gameplay: { ...base.packs.gameplay, output: 'target' },
    } } } });
  `);
  await mkdir(destination);
  await writeFile(join(destination, 'manifest.json'), otherPack);

  await assert.rejects(build({ config }), /without the matching pack UUID/);
  assert.equal(await readFile(join(destination, 'manifest.json'), 'utf8'), otherPack);
  await assert.rejects(stat(join(root, 'dist')), { code: 'ENOENT' });

  await rm(join(destination, 'manifest.json'));
  await build({ config });
  assert.match(await readFile(join(destination, 'scripts/main.js'), 'utf8'), /compiled by the runtime hook/);
  assert.equal(await readFile(join(root, 'dist/resources/data/info.json'), 'utf8'), '{"message":"template: pack-data"}');
  await assert.rejects(stat(join(root, 'dist/gameplay')), { code: 'ENOENT' });

  const overlapping = join(root, 'overlapping.mts');

  await writeFile(overlapping, `
    import { defineConfig } from '@bedrock-core/builder';
    import { project as config } from './project.mts';
    const base = config.profiles.default;
    defineConfig({ profiles: { default: { ...base, packs: {
      ...base.packs, gameplay: { ...base.packs.gameplay, output: 'packs/gameplay/target' },
    } } } });
  `);
  await assert.rejects(build({ config: overlapping }), /overlaps project inputs/);
  await assert.rejects(stat(join(root, 'packs/gameplay/target')), { code: 'ENOENT' });

  const otherProfile = join(root, 'other-profile.mts');
  const otherInput = join(root, 'packs/other');
  const sameManifest = await readFile(join(root, 'packs/gameplay/manifest.json'), 'utf8');

  await mkdir(otherInput);
  await writeFile(join(otherInput, 'manifest.json'), sameManifest);
  await writeFile(otherProfile, `
    import { defineConfig } from '@bedrock-core/builder';
    import { project as config } from './project.mts';
    const base = config.profiles.default;
    defineConfig({ profiles: {
      default: { ...base, packs: {
        ...base.packs, gameplay: { ...base.packs.gameplay, output: 'packs/other' },
      } },
      other: { packs: { other: { input: 'packs/other', output: 'dist/other' } } },
    } });
  `);
  await assert.rejects(build({ config: otherProfile }), /overlaps project inputs/);
  assert.equal(await readFile(join(otherInput, 'manifest.json'), 'utf8'), sameManifest);
});

test('preserves previous deployments when superseded or when a later destination fails to publish', async (t) => {
  const root = await setup(t);
  const config = join(root, 'config.mts');
  const initial = await build({ config, profile: 'deploy' });
  const script = join(initial.packOutputs.gameplay, 'scripts/main.js');
  const previous = await readFile(script, 'utf8');

  await writeFile(join(root, 'shared/prefix.ts'), 'export const prefix = "next build: ";');
  await assert.rejects(build({ config, profile: 'deploy' }, { beforeCommit: async () => false }), SupersededBuild);
  assert.equal(await readFile(script, 'utf8'), previous);

  await assert.rejects(build({ config, profile: 'deploy' }, {
    async beforeCommit() {
      await assert.rejects(build({ config, profile: 'deploy' }), /Could not lock/);
      assert.equal(await readFile(script, 'utf8'), previous);

      return false;
    },
  }), SupersededBuild);

  const blocked = join(root, 'build/blocked');
  const conflict = join(root, 'conflict.mts');

  await writeFile(conflict, `
    import { defineConfig } from '@bedrock-core/builder';
    import { project as config } from './project.mts';
    const base = config.profiles.deploy;
    defineConfig({ profiles: { default: { ...base, packs: {
      ...base.packs, resources: { ...base.packs.resources, output: 'build/blocked' },
    } } } });
  `);
  await assert.rejects(build({ config: conflict }, {
    async beforeCommit() {
      await mkdir(blocked);
      await writeFile(join(blocked, 'keep.txt'), 'independent writer');

      return true;
    },
  }), /Could not publish/);
  assert.equal(await readFile(script, 'utf8'), previous);
  assert.equal(await readFile(join(blocked, 'keep.txt'), 'utf8'), 'independent writer');
});

test('migrates a plugin output lock and retires the owned directory when the plugin is removed', async (t) => {
  const root = await setup(t);
  const config = join(root, 'plugin-output.mts');
  const output = join(root, 'generated/api');
  const legacyLock = join(root, 'generated/.bedrock-core-builder-api.lock');

  await mkdir(output, { recursive: true });
  await writeFile(join(output, 'stale.txt'), 'old API');
  await writeFile(legacyLock, (await realpath(root)) + '\0default');
  await writeFile(config, `
    import { defineConfig } from '@bedrock-core/builder';
    import { project as config } from './project.mts';
    const base = config.profiles.default;
    defineConfig({ profiles: { default: {
      ...base,
      plugins: [...base.plugins, {
        name: 'plugin-output',
        setup(api) {
          api.outputDirectory('generated/api', () => [{ path: 'index.d.ts', content: 'export {};' }]);
        },
      }],
    } } });
  `);

  await build({ config });
  assert.deepEqual(await readdir(join(root, 'generated')), ['api']);
  assert.deepEqual(await readdir(output), ['index.d.ts']);

  await build({ config: join(root, 'config.mts') });
  await assert.rejects(stat(output), { code: 'ENOENT' });
});
