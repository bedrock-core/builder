import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { appendFile, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { build } from '../src/build.ts';
import type { WatchMessage } from '../src/watch.ts';
import { cli, run, setup } from './fixtures.ts';

type BuildResult = Awaited<ReturnType<typeof build>>;
const main = 'script:gameplay:scripts/main.ts';
const independent = 'script:gameplay:scripts/independent.ts';
const generated = 'files:gameplay:generator:1/data/value.ts';
const extra = 'files:gameplay:generator:1/data/extra.ts';
const input = 'files:gameplay:input:0/data/input.txt';
const output = 'output/packs/gameplay';

function buildFixture(root: string, ...args: string[]) {
  const result = run(root, 'build', ...args);

  assert.equal(result.status, 0, result.stderr);

  return JSON.parse(result.stdout) as BuildResult;
}

function status(result: BuildResult, id: string) {
  return result.compilations.find(entry => entry.id === id)?.status;
}

test('replays persistent emissions and rebuilds only changed inputs and consumers', async (t) => {
  const root = await setup(t, 'incremental');
  const env = 'BEDROCK_BUILDER_FIXTURE_VALUE';
  const original = process.env[env];

  t.after(() => {
    if (original === undefined) {
      delete process.env[env];
    } else {
      process.env[env] = original;
    }
  });

  const authored = join(root, 'packs/gameplay/data');
  const exported = join(root, output);

  process.env[env] = 'first';
  const cold = buildFixture(root);

  assert.equal(status(cold, main), 'executed');
  assert.equal(status(cold, generated), 'executed');
  assert.equal(status(cold, 'template:gameplay:data/host.ts'), 'executed');
  process.env[env] = 'second';
  const warm = buildFixture(root);

  for (const id of [input, generated, extra, main, independent, 'template:gameplay:data/host.ts']) {
    assert.equal(status(warm, id), 'cached', id);
  }

  assert.equal(status(warm, 'files:gameplay:host-input:2/data/host.ts'), 'executed');
  assert.deepEqual(JSON.parse(await readFile(join(exported, 'data/host.json'), 'utf8')), { label: 'first config', value: 'second', extra: null });

  await writeFile(join(authored, 'input.txt'), 'edited artifact');
  const changed = buildFixture(root);

  for (const id of [input, generated, main]) {
    assert.equal(status(changed, id), 'executed', id);
  }

  for (const id of [extra, independent]) {
    assert.equal(status(changed, id), 'cached', id);
  }

  assert.match(await readFile(join(exported, 'scripts/main.js'), 'utf8'), /edited artifact/);
  assert.equal(await readFile(join(exported, 'data/value.json'), 'utf8'), '{"input":"edited artifact"}');

  await appendFile(join(authored, 'value.ts'), '\n// Same generated JSON.\n');
  const equivalent = buildFixture(root);

  assert.equal(status(equivalent, generated), 'executed');
  assert.equal(status(equivalent, main), 'cached');

  await writeFile(join(root, 'shared/message.ts'), 'export const message = \'changed helper\';');
  const imported = buildFixture(root);

  assert.equal(status(imported, main), 'executed');
  assert.equal(status(imported, independent), 'cached');
  assert.match(await readFile(join(exported, 'scripts/main.js'), 'utf8'), /changed helper/);

  await rm(join(authored, 'extra.ts'));
  const removed = buildFixture(root);

  assert.equal(status(removed, extra), undefined);
  assert.equal(status(removed, main), 'cached');
  await assert.rejects(readFile(join(exported, 'data/extra.json')), { code: 'ENOENT' });

  await writeFile(join(authored, 'input.txt'), 'configured');
  buildFixture(root);
  assert.equal(await readFile(join(exported, 'data/value.json'), 'utf8'), '{"input":"first config"}');
  await writeFile(join(root, 'shared/config.ts'), 'export const label = \'second config\';');
  const configChanged = buildFixture(root);

  assert.equal(status(configChanged, input), 'executed');
  assert.equal(status(configChanged, independent), 'cached');
  assert.equal(await readFile(join(exported, 'data/value.json'), 'utf8'), '{"input":"second config"}');

  const bypass = buildFixture(root, '--no-cache');

  assert.ok(bypass.compilations.every(compilation => compilation.status === 'executed'));
});

test('invalidates compiler cache when tsconfig appears or its parent changes', async (t) => {
  const root = await setup(t, 'incremental');

  buildFixture(root);
  assert.equal(status(buildFixture(root), main), 'cached');

  await writeFile(join(root, 'tsconfig.json'), '{ "extends": "./compiler-base.json" }');
  const base = join(root, 'compiler-base.json');

  await writeFile(base, '{ "compilerOptions": { "useDefineForClassFields": false } }');
  assert.equal(status(buildFixture(root), main), 'executed');
  assert.equal(status(buildFixture(root), main), 'cached');

  await writeFile(base, '{ "compilerOptions": { "useDefineForClassFields": true } }');
  assert.equal(status(buildFixture(root), main), 'executed');
});

test('a damaged cache record is a miss and output stays reproducible', async (t) => {
  const root = await setup(t, 'incremental');
  const directory = join(root, '.bedrock-core/cache/build');
  const previous = join(directory, 'previous-profile');

  await mkdir(previous, { recursive: true });
  await writeFile(join(previous, 'record.json'), '{}');
  buildFixture(root);

  const expected = await readFile(join(root, output, 'scripts/main.js'));
  const keys = (await readdir(directory)).filter(path => path.endsWith('.entry'));

  assert.ok(keys.length > 1);
  assert.equal(await readFile(join(previous, 'record.json'), 'utf8'), '{}');
  await Promise.all(keys.map(path => writeFile(join(directory, path), 'incomplete record')));
  assert.equal(status(buildFixture(root), main), 'executed');
  assert.deepEqual(await readFile(join(root, output, 'scripts/main.js')), expected);
  assert.equal(status(buildFixture(root), main), 'cached');
});

test('watch reloads config dependencies, ignores its own exports and keeps the last snapshot on failure', { timeout: 20_000 }, async (t) => {
  const root = await setup(t, 'incremental');
  const external = await mkdtemp(join(tmpdir(), 'bedrock-builder-external-test-'));

  t.after(() => rm(external, { recursive: true, force: true }));
  const extraInput = join(external, 'extra.txt');
  const child = spawn(process.execPath, [cli, 'watch'], {
    cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, BEDROCK_BUILDER_FIXTURE_EXTERNAL: extraInput },
  });
  const closed = once(child, 'close');
  const events: WatchMessage[] = [];
  const stdout = createInterface({ input: child.stdout });
  let stderr = '';

  stdout.on('line', line => events.push(JSON.parse(line) as WatchMessage));
  child.stderr.setEncoding('utf8').on('data', (data) => {
    stderr += data;
  });

  async function until<T>(check: () => T | undefined): Promise<T> {
    for (let attempt = 0; attempt < 400; attempt += 1) {
      const match = check();

      if (match !== undefined) {
        return match;
      }

      assert.equal(child.exitCode, null, stderr);
      await delay(20);
    }

    assert.fail('Timed out waiting for watch: ' + JSON.stringify(events) + '\n' + stderr);
  }

  try {
    const source = join(root, 'packs/gameplay/data/input.txt');
    const exported = join(root, output, 'data/value.json');

    assert.equal((await until(() => events[0])).type, 'build');
    await delay(280);
    assert.equal(events.length, 1);

    await writeFile(source, 'interim');
    await until(() => stderr.includes('incremental fixture read interim input') ? true : undefined);
    assert.equal(await readFile(exported, 'utf8'), '{"input":"first"}');
    await writeFile(source, 'final');
    const rebuilt = await until(() => events[1]);

    assert.equal(rebuilt.type, 'build');
    assert.equal(status(rebuilt.result, main), 'executed');
    assert.equal(status(rebuilt.result, independent), 'cached');
    assert.equal(await readFile(exported, 'utf8'), '{"input":"final"}');

    await writeFile(source, 'error');
    const failure = await until(() => events[2]);

    assert.equal(failure.type, 'error');
    assert.match(failure.message, /Invalid incremental fixture input/);
    assert.equal(await readFile(exported, 'utf8'), '{"input":"final"}');

    await writeFile(source, 'recovered');
    const configInput = join(root, 'shared/config.ts');

    await writeFile(configInput + '.next', 'export const label = \'reloaded config\';');
    await rename(configInput + '.next', configInput);
    await rm(join(root, 'packs/gameplay/data/extra.ts'));
    assert.equal((await until(() => events[3])).type, 'build');
    assert.equal(await readFile(exported, 'utf8'), '{"input":"recovered"}');
    assert.match(await readFile(join(root, output, 'data/host.json'), 'utf8'), /reloaded config/);
    await assert.rejects(readFile(join(root, output, 'data/extra.json')), { code: 'ENOENT' });

    await writeFile(extraInput, 'new external input');
    const externalChange = await until(() => events[4]);

    assert.equal(externalChange.type, 'build');
    assert.equal(status(externalChange.result, main), 'cached');
    assert.match(await readFile(join(root, output, 'data/host.json'), 'utf8'), /new external input/);
  } finally {
    child.kill('SIGTERM');
    await closed;
  }
});
