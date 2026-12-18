import assert from 'node:assert/strict';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { run, setup } from './fixtures.ts';

const producer = 'files:gameplay:input:0';
const side = 'files:resources:side:1';
const generator = 'files:gameplay:generator:2';
const script = 'script:gameplay:scripts/main.ts';
const summary = 'files:gameplay:summary:3';

test('plans generated imports as producer dependencies and batches independent jobs', async (t) => {
  const root = await setup(t, 'generated-imports');
  const plan = run(root, 'plan');

  assert.equal(plan.status, 0, plan.stderr);
  const { graph } = JSON.parse(plan.stdout);
  const entries = new Map<string, { dependencies: { job: string; artifacts: string[] }[] }>(
    graph.jobs.map((job: { id: string }) => [job.id, job]),
  );

  assert.ok(entries.get(generator)!.dependencies.some(edge => edge.job === producer && edge.artifacts.includes('input')));
  assert.ok(entries.get(script)!.dependencies.some(edge => edge.job === generator && edge.artifacts.includes('generator:gameplay:data/settings.json')));
  assert.deepEqual(graph.batches, [
    ['manifest'], [producer, side], [generator], [summary], [script], ['publish'],
  ]);
  await assert.rejects(stat(join(root, 'dist')), { code: 'ENOENT' });

  const sideText = await readFile(join(root, 'packs/resources/data/side.txt'), 'utf8');
  const built = run(root, 'build');

  assert.equal(built.status, 0, built.stderr);
  assert.equal(await readFile(join(root, 'dist/gameplay/data/settings.json'), 'utf8'), '{"value":8}');
  const report = JSON.parse(await readFile(join(root, 'dist/gameplay/data/summary.json'), 'utf8'));

  assert.deepEqual(report, { label: 'Independent inputs', input: { count: 4 }, side: sideText });
  await assert.rejects(stat(join(root, 'dist/resources/data/side.txt')), { code: 'ENOENT' });
});

test('rejects a generator before its input even when the dependency is acyclic', async (t) => {
  const root = await setup(t, 'generated-imports');
  const config = join(root, 'config.mts');
  const original = await readFile(config, 'utf8');

  await writeFile(config, original.replace(/(\s+input,\s+side,)(\s+generator\(.*\),)/, '$2$1'));
  const result = run(root, 'plan');

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Artifact input is read too early.*input.*before.*generator/);
  await assert.rejects(stat(join(root, 'dist')), { code: 'ENOENT' });
});

test('rejects missing and late producers without running or publishing their jobs', async (t) => {
  const root = await setup(t, 'generated-imports');
  const config = join(root, 'config.mts');
  const original = await readFile(config, 'utf8');

  for (const [required, expected] of [
    ['unavailable', /requires artifact unavailable with no producer/],
    ['generator:gameplay:data/settings.json', /Artifact generator:gameplay:data\/settings.json is read too early.*generator.*before.*input/],
  ] as const) {
    await writeFile(config, original.replace('produces: [\'input\']', 'produces: [\'input\'], requires: [\'' + required + '\']'));
    const rejected = run(root, 'plan');

    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stderr, expected);
    await assert.rejects(stat(join(root, 'dist')), { code: 'ENOENT' });
  }
});

test('verifies a declared artifact was emitted before starting its consumers', async (t) => {
  const root = await setup(t, 'generated-imports');
  const successful = run(root, 'build');

  assert.equal(successful.status, 0, successful.stderr);
  const output = join(root, 'dist/gameplay/data/settings.json');
  const previous = await readFile(output, 'utf8');
  const config = join(root, 'config.mts');
  const original = await readFile(config, 'utf8');

  await writeFile(config, original.replace('produces: [\'input\']', 'produces: [\'input\', \'unemitted\']'));
  const rejected = run(root, 'build');

  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /did not produce declared artifact unemitted/);
  assert.equal(await readFile(output, 'utf8'), previous);
});

test('checks a late-bound artifact exists before executing an explicit consumer', async (t) => {
  const root = await setup(t, 'generated-imports');
  const config = join(root, 'config.mts');
  const original = await readFile(config, 'utf8');

  await writeFile(config, original.replace('requires: [\'input\', \'side\']', 'requires: [\'generator:gameplay:data/unemitted.json\']'));
  const plan = run(root, 'plan');

  assert.equal(plan.status, 0, plan.stderr);
  const rejected = run(root, 'build');

  assert.notEqual(rejected.status, 0);
  assert.match(rejected.stderr, /requires artifact generator:gameplay:data\/unemitted\.json, but its producers emitted no matching artifact/);
  await assert.rejects(stat(join(root, 'dist')), { code: 'ENOENT' });
});
