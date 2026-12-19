import fs from 'fs-extra';
import path from 'node:path';

/** Full framework starter, behavior-only scripting starter, or resource-only starter. */
export type ProjectPreset = 'full' | 'script' | 'resource';

/** Apply a preset only to the newly copied project directory. */
export async function applyPreset(root: string, preset: ProjectPreset, displayName: string, description: string): Promise<void> {
  if (preset === 'full') {
    return;
  }

  const packageFile = path.join(root, 'package.json');
  const pkg = await fs.readJson(packageFile);

  const eslintFile = path.join(root, 'eslint.config.mjs');
  const eslint = await fs.readFile(eslintFile, 'utf8');

  await fs.writeFile(eslintFile, eslint
    .replace(/^import coreHooks from '@bedrock-core\/ui\/eslint';\r?\n/m, '')
    .replace(/^\s*coreHooks\.configs\.recommended,\r?\n/m, ''));
  delete pkg.devDependencies['eslint-plugin-react-hooks'];
  delete pkg.devDependencies['@types/node'];
  delete pkg.devDependencies['@types/picomatch'];
  await fs.remove(path.join(root, 'tsconfig.build.json'));

  for (const directory of ['packs/RP/guides', 'packs/RP/texts', 'packs/RP/ui', 'packs/BP/blocks', 'packs/BP/entities', 'packs/BP/loot_tables']) {
    await fs.remove(path.join(root, directory));
  }

  for (const name of ['builder-generator', 'ui-compiler', 'bedrock-types']) {
    delete pkg.devDependencies['@bedrock-core/' + name];
  }

  pkg.dependencies = preset === 'script'
    ? Object.fromEntries(['@minecraft/common', '@minecraft/server', '@minecraft/vanilla-data'].map(name => [name, pkg.dependencies[name]]))
    : {};

  if (preset === 'resource') {
    await fs.remove(path.join(root, 'packs/BP'));
    await fs.remove(path.join(root, 'tsconfig.test.json'));
    pkg.exports['./manifest.json'] = './packs/RP/manifest.json';
    delete pkg.scripts['build:test'];
    delete pkg.scripts['watch:test'];
    delete pkg.scripts['test:mc'];
    delete pkg.scripts['test:mc:debug'];
    delete pkg.scripts['test:mc:profile'];
    await fs.remove(path.join(root, '.vscode/launch.json'));
    await fs.remove(path.join(root, '.vscode/tasks.json'));
    delete pkg.scripts.typecheck;
    delete pkg.devDependencies['typescript-native'];
    delete pkg.devDependencies['@minecraft/server-gametest'];
    const file = path.join(root, 'packs/RP/manifest.json');
    const manifest = await fs.readJson(file);

    delete manifest.dependencies;
    const texts = path.join(root, 'packs/RP/texts');

    await fs.ensureDir(texts);
    await fs.writeJson(path.join(texts, 'languages.json'), ['en_US']);
    const line = (value: string): string => value.replace(/[\r\n]+/g, ' ');

    await fs.writeFile(path.join(texts, 'en_US.lang'), `pack.name=${line(displayName)}\npack.description=${line(description)}\n`);

    if (manifest.metadata) {
      delete manifest.metadata.product_type;
    }

    await fs.writeJson(file, manifest, { spaces: 2 });
    await fs.writeJson(path.join(root, 'tsconfig.json'), { compilerOptions: { noEmit: true }, include: ['.bedrock-core/generated/**/*.d.ts'] }, { spaces: 2 });
  } else {
    pkg.scripts.typecheck = 'node node_modules/typescript-native/bin/tsc --noEmit';
    await fs.remove(path.join(root, 'packs/RP'));
    await fs.remove(path.join(root, 'packs/BP/scripts/settings.ts'));

    for (const name of ['manifest.json', 'manifest.test.json']) {
      const file = path.join(root, 'packs/BP', name);
      const manifest = await fs.readJson(file);

      if (manifest.header) {
        manifest.header.name = displayName;
        manifest.header.description = description;
      }

      manifest.dependencies = manifest.dependencies.filter((dependency: { module_name?: string }) =>
        dependency.module_name === '@minecraft/server' || dependency.module_name === '@minecraft/server-gametest');
      await fs.writeJson(file, manifest, { spaces: 2 });
    }

    await fs.writeFile(path.join(root, 'packs/BP/scripts/main.ts'), `import { world } from '@minecraft/server';
import manifest from '../manifest.json';

world.afterEvents.playerSpawn.subscribe(({ player, initialSpawn }) => {
  if (initialSpawn) player.sendMessage({ translate: manifest.header.name });
});
`);
    const tsconfig = await fs.readJson(path.join(root, 'tsconfig.json'));

    delete tsconfig.compilerOptions.jsx;
    delete tsconfig.compilerOptions.jsxImportSource;
    tsconfig.include = ['packs/BP/scripts/**/*', '.bedrock-core/generated/**/*.d.ts'];
    await fs.writeJson(path.join(root, 'tsconfig.json'), tsconfig, { spaces: 2 });
  }

  await fs.writeJson(packageFile, pkg, { spaces: 2 });
}
