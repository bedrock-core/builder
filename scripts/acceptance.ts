import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { validatePackDocuments, type ContentPack } from '@bedrock-core/builder-validation/content';
import { validateWithCreatorTools } from '../packages/validation/src/creator-tools.ts';
import { run, setup } from '../test/fixtures.ts';

const native = process.argv.includes('--native');
const projectRoot = resolve(process.env.BUILDER_ACCEPTANCE_DEPENDENCY_ROOT ?? '.');
const expectedTypes = process.env.BUILDER_EXPECTED_TYPES_VERSION;
const report = resolve(process.env.BUILDER_CREATOR_TOOLS_REPORT ?? '.bedrock-core/acceptance/creator-tools.json');

test('Builder assembles and validates linked packs', async (t) => {
  const root = await setup(t, 'acceptance');
  const build = run(root, 'build');

  assert.equal(build.status, 0, build.stderr || build.stdout);
  const output = join(root, 'dist/default');
  const packs: ContentPack[] = [
    { id: 'logic', path: join(output, 'BP'), kind: 'behavior' },
    { id: 'assets', path: join(output, 'RP'), kind: 'resource' },
    { id: 'theme', path: join(output, 'theme'), kind: 'resource' },
  ];
  const json = async (file: string) => JSON.parse(await readFile(join(output, file), 'utf8'));
  const manifest = await json('BP/manifest.json');
  const targetVersion = manifest.header.min_engine_version;
  const entry = 'scripts/main.js';

  assert.equal(manifest.modules.find((module: { type: string }) => module.type === 'script')?.entry, entry);
  assert.deepEqual(manifest.dependencies.filter((dep: { uuid?: string }) => dep.uuid),
    await Promise.all(['RP', 'theme'].map(async (pack) => {
      const { uuid, version } = (await json(pack + '/manifest.json')).header;

      return { uuid, version };
    })));
  assert.match(await readFile(join(output, 'BP', entry), 'utf8'), /minecraft:apple/);
  assert.equal((await json('BP/items/token.json'))['minecraft:item'].description.identifier, 'builder_acceptance:token');
  assert.equal((await json('BP/loot_tables/drop.json')).pools[0].entries[0].name, 'minecraft:apple');

  const result = await validateWithCreatorTools(packs, { projectRoot }, undefined, targetVersion);

  await mkdir(dirname(report), { recursive: true });
  await writeFile(report, JSON.stringify(result, null, 2) + '\n');
  assert.deepEqual(result.diagnostics.filter(issue => issue.severity === 'error'), []);
  assert(result.rules.length, 'Creator Tools must run validation rules');
  t.diagnostic(`Creator Tools ${result.version} ran ${result.rules.length} rules on ${packs.length} packs`);

  // A compatibility row can target a game build without a matching Types release.
  const documents = await validatePackDocuments({
    packs, projectRoot, targetVersion,
    mode: expectedTypes === '' ? 'skip' : 'strict',
    typesRoot: expectedTypes ? join(projectRoot, 'node_modules/@bedrock-core/bedrock-types') : undefined,
  });

  if (expectedTypes) {
    assert.equal(documents.typesVersion, expectedTypes, 'The fixture must use the installed candidate declarations');
  }

  if (documents.typesVersion) {
    assert(documents.files.some(file => file.file === 'items/token.json' && file.category));
    t.diagnostic('Bedrock Types ' + documents.typesVersion);
  }

  if (native) {
    const tests = run(root, 'build', '--profile', 'test');

    assert.equal(tests.status, 0, tests.stderr || tests.stdout);
    await runGameTests(join(root, 'dist/test'));
  }
});

async function runGameTests(packs: string): Promise<void> {
  const runner = process.env.BUILDER_BDS_RUNNER ?? 'node_modules/@bedrock-core/bds-runner/bin/bc-bds.mjs';
  const result = resolve(process.env.BUILDER_BDS_RESULT ?? '.bedrock-core/acceptance/gametest.json');

  execFileSync(process.execPath, [runner, 'run', '--packs', packs, '--tag', 'builder_acceptance',
    '--expect-registered', '2', '--timeout', '180', '--quiet', '--json', result], { stdio: 'inherit', windowsHide: true });
  const { bdsVersion, verdicts } = JSON.parse(await readFile(result, 'utf8')) as {
    bdsVersion: string;
    verdicts: { id: string; outcome: string }[];
  };

  if (process.env.BC_BDS_VERSION) {
    assert.equal(bdsVersion, process.env.BC_BDS_VERSION);
  }

  assert.equal(verdicts.length, 2);
  assert.deepEqual(verdicts.filter(test => test.outcome === 'pass').map(test => test.id).sort(), [
    'builder_acceptance:compiled_content_resolves',
    'builder_acceptance:generated_item_loads',
  ]);
}
