import assert from 'node:assert/strict';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { build } from '../src/build.ts';
import { run, setup } from './fixtures.ts';

type BuildResult = Awaited<ReturnType<typeof build>>;
const main = 'script:gameplay:scripts/main.ts';
const other = 'script:gameplay:scripts/other.ts';
const independent = 'script:gameplay:scripts/independent.ts';
const template = 'files:gameplay:module-fixture:0/templates/content.ts';

function compile(root: string, ...args: string[]) {
  const result = run(root, 'build', ...args);

  assert.equal(result.status, 0, result.stderr);

  return JSON.parse(result.stdout) as BuildResult;
}

function status(result: BuildResult, id: string) {
  return result.compilations.find(entry => entry.id === id)?.status;
}

async function publishedJson(root: string, path: string) {
  return JSON.parse(await readFile(join(root, 'dist', path), 'utf8'));
}

test('builds the selected manifest and publishes JSON used by module transforms', async (t) => {
  const root = await setup(t, 'module-artifacts');
  const authored = join(root, 'packs/gameplay/data/settings.json');

  compile(root, '--profile', 'test');
  const pack = await publishedJson(root, 'gameplay/manifest.json');

  assert.equal(pack.header.name, 'Module Artifacts Test');
  assert.equal(pack.modules[0].entry, 'scripts/main.js');
  assert.equal((await publishedJson(root, 'resources/manifest.json')).header.name, 'Module Artifacts Resources');
  assert.deepEqual(await publishedJson(root, 'resources/texts/label.json'), { label: 'first label' });
  assert.deepEqual(await publishedJson(root, 'gameplay/data/source.json'), { count: 12 });
  assert.deepEqual(await publishedJson(root, 'gameplay/data/settings.json'), { amount: 16, message: 'commented data' });
  assert.deepEqual(await publishedJson(root, 'gameplay/generated/template.json'), {
    result: { name: 'evaluated', count: 12 }, settings: { count: 12 },
  });
  assert.match(await readFile(join(root, 'dist/gameplay/scripts/main.js'), 'utf8'), /commented data/);
  assert.deepEqual(JSON.parse(await readFile(authored, 'utf8')), { amount: 16, message: 'commented data' });
});

test('replays runtime and build-time artifacts and rebuilds only their compiler inputs', async (t) => {
  const root = await setup(t, 'module-artifacts');
  const rules = join(root, 'rules.mts');
  const authoredRules = await readFile(rules, 'utf8');

  await writeFile(rules, authoredRules.replace(
    'if (file.path === \'scripts/shared.ts\') {',
    'if (file.path === \'scripts/shared.ts\') { process.stderr.write(\'shared transform ran\\n\');',
  ));
  const first = run(root, 'build');

  assert.equal(first.status, 0, first.stderr);
  assert.equal(first.stderr.match(/shared transform ran/g)?.length, 1);
  const cold: BuildResult = JSON.parse(first.stdout);

  for (const id of [main, other, independent, template]) {
    assert.equal(status(cold, id), 'executed', id);
  }

  assert.equal(cold.artifacts.filter(artifact => artifact.path === 'resources/generated/runtime.json').length, 1);
  assert.deepEqual(await publishedJson(root, 'resources/generated/runtime.json'), { label: 'first label' });
  assert.deepEqual(await publishedJson(root, 'gameplay/generated/template-module.json'), { compiled: true });
  assert.deepEqual(await readFile(join(root, 'dist/resources/generated/runtime.bin')), Buffer.from([0, 7, 255]));

  await rename(join(root, 'dist'), join(root, 'previous-dist'));
  const warm = compile(root);

  for (const id of [main, other, independent, template]) {
    assert.equal(status(warm, id), 'cached', id);
  }

  assert.deepEqual(await publishedJson(root, 'resources/generated/runtime.json'), { label: 'first label' });
  assert.deepEqual(await publishedJson(root, 'gameplay/generated/template-module.json'), { compiled: true });
  assert.deepEqual(await readFile(join(root, 'dist/resources/generated/runtime.bin')), Buffer.from([0, 7, 255]));

  await writeFile(join(root, 'packs/resources/texts/label.json'), JSON.stringify({ label: 'changed label' }));
  const edited = compile(root);

  assert.equal(status(edited, main), 'executed');
  assert.equal(status(edited, other), 'executed');
  assert.equal(status(edited, independent), 'cached');
  assert.equal(status(edited, template), 'cached');
  assert.deepEqual(await publishedJson(root, 'resources/generated/runtime.json'), { label: 'changed label' });
  assert.match(await readFile(join(root, 'dist/gameplay/scripts/main.js'), 'utf8'), /changed label/);

  await writeFile(join(root, 'packs/gameplay/scripts/main.ts'), 'export const message = \'no shared module\';');
  await writeFile(join(root, 'packs/gameplay/scripts/other.ts'), 'export const other = \'no shared module\';');
  await rm(join(root, 'packs/gameplay/templates/content.ts'));
  compile(root);

  for (const path of ['resources/generated/runtime.json', 'resources/generated/runtime.bin', 'gameplay/generated/template-module.json']) {
    await assert.rejects(readFile(join(root, 'dist', path)), { code: 'ENOENT' });
  }
});

test('keeps the previous export when module claims conflict or authored JSON is invalid', async (t) => {
  const root = await setup(t, 'module-artifacts');

  compile(root);
  const old = await readFile(join(root, 'dist/resources/generated/runtime.json'));
  const script = join(root, 'packs/gameplay/scripts/other.ts');
  const original = await readFile(script, 'utf8');

  await writeFile(script, original + '\nexport const duplicate = "DUPLICATE_MODULE_ARTIFACT";');
  const conflict = run(root, 'build');

  assert.notEqual(conflict.status, 0);
  assert.match(conflict.stderr, /conflicts.*resources\/generated\/runtime\.json/);
  assert.deepEqual(await readFile(join(root, 'dist/resources/generated/runtime.json')), old);

  await writeFile(script, original);
  const templatePath = join(root, 'packs/gameplay/templates/content.ts');
  const templateSource = await readFile(templatePath, 'utf8');

  await writeFile(templatePath, templateSource + '\n// TEMPLATE_ERROR');
  const failedTransform = run(root, 'build');

  assert.notEqual(failedTransform.status, 0);
  assert.match(failedTransform.stderr, /Fixture module transform failed/);
  assert.deepEqual(await readFile(join(root, 'dist/resources/generated/runtime.json')), old);
  await writeFile(templatePath, templateSource);

  const resources = join(root, 'packs/resources/generated');

  await mkdir(resources);
  await writeFile(join(resources, 'runtime.json'), '{ "authored": true }');
  const collision = run(root, 'build');

  assert.notEqual(collision.status, 0);
  assert.match(collision.stderr, /Conflicting.*resources\/generated\/runtime\.json/);
  await rm(join(resources, 'runtime.json'));

  const broken = join(resources, 'broken.json');

  await writeFile(broken, '{ "value": }');
  const malformed = run(root, 'build');

  assert.notEqual(malformed.status, 0);
  assert.match(malformed.stderr, /broken\.json/);
  assert.deepEqual(await readFile(join(root, 'dist/resources/generated/runtime.json')), old);
});
