import path from 'node:path';
import { symlink, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { projectFor, put } from './project.js';
import { installUi } from './ui.js';

export async function guidesFor(t, { screens = false, cleanup = true } = {}) {
  const project = await projectFor(t, { cleanup });

  const scope = path.join(project.root, 'node_modules/@bedrock-core');
  const link = process.platform === 'win32' ? 'junction' : 'dir';

  await symlink(fileURLToPath(new URL('../../apps/packages/guides/', import.meta.url)), path.join(scope, 'guides'), link);
  await writeFile(project.configPath, `
    import { defineConfig } from '@bedrock-core/builder';
    import { guides } from '@bedrock-core/guides/builder';

    const { profiles } = ${JSON.stringify(project.config)};
    defineConfig({ profiles: { ...profiles, default: { ...profiles.default, plugins: [guides({ compileScreens: ${screens} })] } } });
  `);
  await put(project.project, 'packs/gameplay/guides/en_US/start.mdx', '# Start\n\nRead [the next page](./next).\n');
  await put(project.project, 'packs/gameplay/guides/en_US/next.md', '# Next\n\nMore information.\n');

  return project;
}

export function guidesOptions(project, settings = {}) {
  return {
    root: project.project, sourceDir: 'packs/gameplay/guides', namespace: 'flow_test', compileScreens: false,
    packs: [{ path: 'packs/visuals', kind: 'resource' }, { path: 'packs/gameplay', kind: 'behavior' }],
    ...settings,
  };
}

/** Small addon-installed guide factories exercising automatic pipeline handoffs. */
export async function installGuides(root) {
  await installUi(root);
  await put(root, 'package.json', JSON.stringify({ type: 'module', dependencies: { '@bedrock-core/guides': '0.0.0' } }));
  await put(root, 'node_modules/@bedrock-core/guides/package.json', JSON.stringify({
    name: '@bedrock-core/guides', type: 'module', exports: './index.js',
    bedrockCore: { i18n: { dir: 'i18n', namespace: 'core' } },
  }));
  await put(root, 'node_modules/@bedrock-core/guides/i18n/en_US.ts', 'export default { guides: { adm: { note: "Note" } } };');
  await put(root, 'node_modules/@bedrock-core/guides/index.js', `
    import { Screen, Text } from '@bedrock-core/ui';
    export const openGuide = () => Date.now();
    export const guideNavigationScreen = (manifest, options = {}) => () => Screen({
      children: Text({ children: typeof options.entry === 'object' ? manifest.pages[options.entry.page] : manifest.home ?? manifest.tree }),
    });
  `);
}

export async function exportedModule(result) {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(path.join(result.outputPaths.gameplay, 'scripts/main.js'), 'utf8');

  return import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
}
