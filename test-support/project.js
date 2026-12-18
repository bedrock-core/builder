import { mkdir, mkdtemp, writeFile, rm, realpath, symlink } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { manifestFor } from './manifest.js';

export async function put(root, relative, content) {
  const file = path.join(root, relative);

  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content);

  return file;
}

export async function projectFor(t, { cleanup = true } = {}) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'builder-flow-')));
  const dispose = () => rm(root, { recursive: true, force: true });

  if (cleanup) {
    t.after(dispose);
  }

  const project = path.join(root, 'project');
  const behavior = manifestFor('script', 'scripts/main.ts');
  const resources = manifestFor('resources');

  behavior.namespace = 'flow_test';
  resources.namespace = 'flow_test';

  behavior.dependencies = [{ uuid: resources.header.uuid, version: resources.header.version }];

  await mkdir(path.join(project, 'packs/gameplay/scripts'), { recursive: true });
  await mkdir(path.join(project, 'packs/visuals'), { recursive: true });
  await writeFile(path.join(project, 'packs/gameplay/manifest.json'), JSON.stringify(behavior));
  await writeFile(path.join(project, 'packs/gameplay/manifest.test.json'), JSON.stringify({
    extends: './manifest.json',
    header: { name: 'Test pack' },
    modules: behavior.modules.map(module => ({ ...module, entry: 'scripts/tests.ts' })),
  }));
  await writeFile(path.join(project, 'packs/visuals/manifest.json'), JSON.stringify(resources));
  await writeFile(path.join(project, 'packs/gameplay/scripts/main.ts'), 'export const value: number = 1;');
  await writeFile(path.join(project, 'packs/gameplay/scripts/tests.ts'), 'export const value: number = 99;');
  await writeFile(path.join(project, 'packs/visuals/asset.json'), '{"value":1}');
  const profile = (output, manifest = 'manifest.json') => ({
    packs: {
      gameplay: { input: './packs/gameplay', output: output + '/gameplay', manifest },
      visuals: { input: './packs/visuals', output: output + '/visuals' },
    },
  });
  const config = { profiles: { default: profile('./dist'), tests: profile('./dist-tests', 'manifest.test.json') } };
  const configPath = path.join(project, 'config.mts');
  const scope = path.join(root, 'node_modules/@bedrock-core');

  await mkdir(scope, { recursive: true });
  await symlink(fileURLToPath(new URL('../', import.meta.url)), path.join(scope, 'builder'), process.platform === 'win32' ? 'junction' : 'dir');
  await writeFile(configPath, `import { defineConfig } from '@bedrock-core/builder';\ndefineConfig(${JSON.stringify(config)});`);

  return { root, project, behavior, resources, config, configPath, dispose };
}
