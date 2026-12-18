import { execFile } from 'node:child_process';
import { copyFile, mkdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify, stripVTControlCharacters } from 'node:util';
import type { FixtureCase } from './cases.ts';
import { writeJson, writePack } from './packs.ts';

const exec = promisify(execFile);
const tests = {
  block: 'blocks/counter.json',
  item: 'items/token.json',
  entity: 'entities/critter.json',
  loot: 'loot_tables/token.json',
} as const;
const expectedNegative = 'missing_block_id';

const gameTests = `
import { BlockPermutation, BlockTypes, EntityTypes, ItemStack, ItemTypes, world } from '@minecraft/server';
import { register } from '@minecraft/server-gametest';

const standard = (name, test) => register('bedrock_types', name, test)
  .structureName('types_fixture:empty')
  .tag('types_fixture')
  .maxTicks(80);

standard('block', test => {
  const type = BlockTypes.get('types_fixture:counter');
  test.assert(type !== undefined, 'Counter block was not registered');
  const permutation = BlockPermutation.resolve(type.id, { 'types_fixture:level': 2 });
  test.assert(permutation.getState('types_fixture:level') === 2, 'Counter state did not survive loading');
  test.succeed();
});

standard('item', test => {
  const type = ItemTypes.get('types_fixture:token');
  test.assert(type !== undefined, 'Token item was not registered');
  test.assert(new ItemStack(type).maxAmount === 16, 'Token stack limit differs from the fixture');
  test.succeed();
});

standard('entity', test => {
  const type = EntityTypes.get('types_fixture:critter');
  test.assert(type !== undefined, 'Critter entity was not registered');
  const entity = test.spawn(type.id, { x: 1, y: 1, z: 1 });
  test.assert(entity.getComponent('minecraft:health')?.effectiveMax === 8, 'Critter health differs from the fixture');
  test.succeed();
});

standard('loot', test => {
  const manager = world.getLootTableManager();
  const table = manager.getLootTable('token');
  test.assert(table !== undefined, 'Token loot table was not registered');
  const loot = manager.generateLootFromTable(table) ?? [];
  const count = loot.reduce((sum, item) => sum + item.amount, 0);
  test.assert(loot.every(item => item.typeId === 'types_fixture:token') && count >= 1 && count <= 2,
    'Loot did not produce the configured item and roll range');
  test.succeed();
});
`.trimStart();

export interface NativeOptions {
  runner: string;
  version: string;
  channel: 'stable' | 'preview';
  serverApi: string;
  gameTestApi?: string;
  cache?: string;
  port?: number;
  offline?: boolean;
}

interface RunnerReport {
  bdsVersion?: string;
  verdicts?: { id: string; outcome: string; error?: string }[];
}

export async function runNative(output: string, engine: string, cases: readonly FixtureCase[], options: NativeOptions) {
  const failures: string[] = [];
  const files = Object.values(tests);
  const base = { version: options.version, channel: options.channel, covered: files };

  if (!/^\d+\.\d+\.\d+\.\d+$/.test(options.version) || !options.version.startsWith(engine + '.')) {
    return { ...base, status: 'failed', failures: ['BDS must be an exact build of the fixture engine ' + engine] };
  }

  const directory = path.join(output, 'native');
  const packRoot = path.join(directory, 'packs');
  const behavior = path.join(packRoot, 'behavior');
  const entries = cases.filter(entry => entry.kind === 'behavior' && entry.batch === 'control' && files.some(file => file === entry.file));
  const negative = cases.find(entry => entry.batch === 'missing-block-id');

  if (entries.length !== files.length || !negative) {
    throw new Error('Missing native fixture document');
  }

  await writePack(packRoot, engine, [...entries, { ...negative, file: 'blocks/' + expectedNegative + '.json' }], {
    serverApi: options.serverApi, gameTestApi: options.gameTestApi ?? '1.0.0-beta',
  });
  const structure = path.join(behavior, 'structures', 'types_fixture', 'empty.mcstructure');
  const script = path.join(behavior, 'scripts', 'main.js');
  const result = path.join(directory, 'result.json');
  const config = path.join(directory, 'bds-runner.json');

  await mkdir(path.dirname(structure), { recursive: true });
  await copyFile(path.join(import.meta.dirname, 'empty.mcstructure'), structure);
  await mkdir(path.dirname(script), { recursive: true });
  await writeFile(script, gameTests);
  await writeJson(config, { properties: { 'content-log-file-enabled': false } });
  const args = [
    path.resolve(options.runner), 'run', '--packs', packRoot, '--config', config, '--tag', 'types_fixture',
    '--expect-registered', String(files.length), '--bds-version', options.version, '--bds-channel', options.channel,
    '--idle', '30', '--timeout', '120', '--port', String(options.port ?? 19146), '--json', result,
  ];

  if (options.offline) {
    args.push('--offline');
  }

  const home = path.join(directory, '.bds');
  const env: NodeJS.ProcessEnv = { ...process.env, BC_BDS_HOME: home };

  delete env.BC_BDS_PATH;

  if (options.cache) {
    if (!options.offline) {
      await mkdir(options.cache, { recursive: true });
    }

    await mkdir(home, { recursive: true });
    await symlink(await realpath(options.cache), path.join(home, 'cache'), process.platform === 'win32' ? 'junction' : 'dir');
  }

  let transcript;

  try {
    const { stdout, stderr } = await exec(process.execPath, args, { cwd: directory, env, timeout: 420_000, maxBuffer: 8 * 1024 * 1024 });

    transcript = stdout + '\n' + stderr;
  } catch (error) {
    const run = error as Error & { stdout?: string; stderr?: string };

    transcript = (run.stdout ?? '') + '\n' + (run.stderr ?? '');
    failures.push('BDS Runner failed. See ' + path.join(directory, 'runner.log') + '.');
  }

  await writeFile(path.join(directory, 'runner.log'), transcript);
  const report: RunnerReport | undefined = await readFile(result, 'utf8').then(data => JSON.parse(data), (error) => {
    if (error.code !== 'ENOENT') {
      throw error;
    }

    return undefined;
  });
  const negativeFinding = stripVTControlCharacters(transcript).split(/\r?\n/)
    .find(line => line.includes(expectedNegative) && /identifier/i.test(line) && /error/i.test(line));

  if (report?.bdsVersion !== options.version) {
    failures.push('BDS Runner did not report the requested exact build ' + options.version);
  }

  for (const name of Object.keys(tests)) {
    if (!report?.verdicts?.some(({ id, outcome }) => id === 'bedrock_types:' + name && outcome === 'pass')) {
      failures.push('Missing passing BDS GameTest bedrock_types:' + name);
    }
  }

  if (!negativeFinding) {
    failures.push('BDS did not report that the fixture block is missing its identifier');
  }

  return {
    ...base, negative: negativeFinding, status: failures.length ? 'failed' : 'passed', report, failures,
  };
}
