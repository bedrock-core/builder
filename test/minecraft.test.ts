import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { createModuleEvaluator } from '../src/evaluate.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const file = { path: 'src/evaluate.ts', absolutePath: join(root, 'src/evaluate.ts') };

test('evaluates the installed Minecraft enums and constants and exports runtime classes', async () => {
  const evaluate = createModuleEvaluator(root);
  const evaluation = {
    entryCode: `
      import { EquipmentSlot, GameMode, CommandPermissionLevel, TicksPerSecond, ItemTypes, Block, world } from '@minecraft/server';
      export default {
        slot: EquipmentSlot.Offhand, mode: GameMode.Creative,
        admin: CommandPermissionLevel.Admin, reverse: CommandPermissionLevel[CommandPermissionLevel.Admin],
        ticks: TicksPerSecond, itemTypes: typeof ItemTypes, block: typeof Block,
        signal: typeof world.afterEvents.playerSpawn.subscribe, players: typeof world.getAllPlayers,
      };
    `,
  };

  const result = await evaluate(file, { ...evaluation, minecraft: true });

  assert.deepEqual(result.value, { slot: 'Offhand', mode: 'Creative', admin: 2, reverse: 'Admin', ticks: 20,
    itemTypes: 'function', block: 'function', signal: 'function', players: 'function' });
  assert.ok(result.inputs.some(input => input.endsWith('index.d.ts')));
  await assert.rejects(evaluate(file, evaluation), /native module cannot run during build-time evaluation/);
  await assert.rejects(evaluate(file, { minecraft: true, entryCode: `import { ItemTypes } from '@minecraft/server'; export default ItemTypes.getAll();` }),
    /@minecraft\/server.ItemTypes.getAll is only available in Minecraft/);
  await assert.rejects(evaluate(file, { minecraft: true, entryCode: `import { world } from '@minecraft/server'; export default world.getAllPlayers();` }),
    /@minecraft\/server.world.getAllPlayers is only available in Minecraft/);
});

test('exports every runtime value declared by the installed Minecraft Server package', async () => {
  const declaration = createRequire(import.meta.url).resolve('@minecraft/server/index.d.ts');
  const program = ts.createProgram([declaration], { skipLibCheck: true, types: [] });
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(declaration);

  assert.ok(source);
  const module = checker.getSymbolAtLocation(source);

  assert.ok(module);
  const expected = checker.getExportsOfModule(module)
    .filter(symbol => ((symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol).flags & ts.SymbolFlags.Value) !== 0)
    .map(symbol => symbol.name).sort();
  const result = await createModuleEvaluator(root)(file, {
    minecraft: true,
    entryCode: 'import * as api from "@minecraft/server"; export default Object.keys(api).sort();',
  });

  assert.deepEqual(result.value, expected);
});

test('allows deliberate overrides without replacing canonical enum values', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'bedrock-core-minecraft-mock-'));

  t.after(() => rm(directory, { recursive: true, force: true }));
  const override = join(directory, 'server.mjs');

  await writeFile(override, 'export const EquipmentSlot = {}; export class ItemStack { constructor(id) { this.id = id; } }');
  const result = await createModuleEvaluator(root)(file, {
    minecraft: true, aliases: { '@minecraft/server': override },
    entryCode: `import { EquipmentSlot, ItemStack, GameMode } from '@minecraft/server'; export default [EquipmentSlot.Head, new ItemStack('test').id, GameMode.Survival];`,
  });

  assert.deepEqual(result.value, ['Head', 'test', 'Survival']);
});
