import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';

export { cli, run } from '../test-support/project.ts';
const sdk = new URL('../src/', import.meta.url).href;
const rolldown = import.meta.resolve('rolldown');

type Fixture = 'basic' | 'manifest-profiles' | 'generator' | 'generator-addon' | 'generated-imports' | 'incremental' | 'validation' | 'json-compat' | 'module-artifacts' | 'pack-scripts';

export async function setup(t: TestContext, fixture: Fixture = 'basic') {
  const root = await mkdtemp(join(tmpdir(), 'bedrock-core-builder-test-'));

  t.after(() => rm(root, { recursive: true, force: true }));
  await cp(fileURLToPath(new URL('../fixtures/' + fixture + '/', import.meta.url)), root, {
    recursive: true,
    filter: source => !['dist', 'node_modules', 'output'].includes(basename(source)) && !basename(source).startsWith('.bedrock-core-builder-'),
  });

  // Use the checkout's SDK when exercising a copied TypeScript configuration.
  const configs = fixture === 'module-artifacts' ? ['config.mts', 'rules.mts'] : ['config.mts'];

  for (const name of configs) {
    const path = join(root, name);
    const config = await readFile(path, 'utf8');

    await writeFile(path, config.replaceAll('../../src/', sdk).replace('\'rolldown\'', JSON.stringify(rolldown)));
  }

  if (['generator', 'generator-addon', 'generated-imports', 'incremental', 'pack-scripts'].includes(fixture)) {
    const modules = fileURLToPath(new URL('../node_modules', import.meta.url));

    await symlink(modules, join(root, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  }

  if (fixture === 'validation') {
    const modules = join(root, 'node_modules');

    await mkdir(modules);
    await symlink(fileURLToPath(new URL('../node_modules/@bedrock-core', import.meta.url)),
      join(modules, '@bedrock-core'), process.platform === 'win32' ? 'junction' : 'dir');
  }

  if (fixture === 'manifest-profiles') {
    const scope = join(root, 'node_modules/@bedrock-core');

    await mkdir(scope, { recursive: true });
    const module = fileURLToPath(new URL('../node_modules/@bedrock-core/builder-generator', import.meta.url));

    await symlink(module, join(scope, 'builder-generator'), process.platform === 'win32' ? 'junction' : 'dir');
  }

  return root;
}
