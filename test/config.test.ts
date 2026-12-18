import assert from 'node:assert/strict';
import { cp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { resolveConfig } from '../src/config.ts';
import { defineConfig } from '../src/index.ts';
import { setup } from './fixtures.ts';

const sdk = 'import { defineConfig } from \'@bedrock-core/builder\';';
const project = 'import { project } from \'./project.mts\';';

test('requires exactly one call to defineConfig and no exports', async (t) => {
  const root = await setup(t);
  const cases = [
    ['', /call defineConfig/],
    ['export default project;', /no exports/],
    ['export default defineConfig(project);', /no exports/],
    ['defineConfig(project); export { project };', /no exports/],
    ['defineConfig(project); defineConfig(project);', /only once/],
  ] as const;

  for (const [index, [source, error]] of cases.entries()) {
    const file = join(root, 'invalid-' + index + '.mts');

    await writeFile(file, [sdk, project, source].join('\n'));
    await assert.rejects(resolveConfig(file), error);
  }

  const commonJS = join(root, 'invalid.cjs');

  await writeFile(commonJS, 'module.exports = { profiles: {} };');
  await assert.rejects(resolveConfig(commonJS), /no exports/);
  assert.throws(() => defineConfig({ profiles: {} }), /inside a Builder configuration/);
});

test('isolates overlapping module evaluations and shares repeated reads of a config', async (t) => {
  const root = await setup(t);
  const a = join(root, 'a.mts');
  const b = join(root, 'b.mts');

  await writeFile(a, `${sdk}
    ${project}
    await new Promise(resolve => setImmediate(resolve));
    defineConfig({ ...project, defaultProfile: 'trace' });
  `);
  await writeFile(b, `${sdk}
    ${project}
    defineConfig({ ...project, defaultProfile: 'deploy' });
  `);
  const configs = await Promise.all([resolveConfig(a), resolveConfig(b), resolveConfig(a, 'release')]);

  assert.deepEqual(configs.map(config => config.profile), ['trace', 'deploy', 'release']);
  assert.equal((await resolveConfig(a)).profile, 'trace');
});

test('accepts a project SDK loaded separately from the CLI', async (t) => {
  const root = await setup(t);
  const file = join(root, 'separate.mts');

  await cp(new URL('../src/', import.meta.url), join(root, 'sdk'), { recursive: true });
  await writeFile(file, `
    import { defineConfig } from './sdk/index.ts';
    ${project}
    defineConfig(project);
  `);
  const config = await resolveConfig(file);

  assert.equal(config.profile, 'default');
  assert.equal(config.plugins.length, 2);
});

test('rejects strings and module descriptors without loading them as project plugins', async (t) => {
  const root = await setup(t);

  for (const [index, entry] of ['\'./missing.mts\'', '{ module: \'./missing.mts\', options: {} }'].entries()) {
    const file = join(root, 'plugins-' + index + '.mts');

    await writeFile(file, `${sdk}
      ${project}
      defineConfig({ profiles: { default: { ...project.profiles.default, plugins: [${entry}] } } });
    `);
    await assert.rejects(resolveConfig(file), /Import each plugin/);
  }
});
