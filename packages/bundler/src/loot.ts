import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { BuildContext } from '@bedrock-core/builder-plugin';
import { isEnumDeclaration, isStringLiteral } from 'typescript-native/ast';
import { trackedCompiler } from './typescript.ts';
import { parsePackJson } from './vanilla/pack.mjs';

import { checkComponent, checkScriptConditions, checkScriptFunctions, hasLootExtensions, includedLootPaths, nativeLootConditions, prepareExplicitToolTables, projectLootTable, scriptEntries, usesNativeAlternatives, type LootSupport } from './loot-table.ts';

const folders = ['modifiers', 'predicates', 'item_modifiers'] as const;
const modifierSources = new Set(['entity_death', 'entity_drop', 'block_break', 'entity_equipment']);
const lootId = /^[a-z0-9_.-]+:[a-z0-9_./-]+$/;

type Folder = typeof folders[number];
type Category = Folder | 'tables';

interface LootArtifact {
  module: string;
  revision: string;
  inputs: string[];
}

/** JSON uses the same component IDs as the consuming pack's installed Script API declarations. */
function nativeComponentCheck(context: BuildContext, publisher: string): NonNullable<LootSupport['hasNativeComponent']> {
  const enums = { entity: 'EntityComponentTypes', block: 'BlockComponentTypes', item: 'ItemComponentTypes' };
  let members: Map<string, Set<string>> | null | undefined;

  return (kind, id) => {
    if (members === undefined) {
      let file: string;

      try {
        file = createRequire(publisher).resolve('@minecraft/server/index.d.ts', { paths: [context.projectRoot, path.dirname(publisher)] });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'MODULE_NOT_FOUND') {
          throw error;
        }

        // A JavaScript-only pack may have no SDK installed. The runtime validates against the game's enums.
        members = null;

        return true;
      }

      context.registerDependency(file);
      using api = trackedCompiler(file => context.registerDependency(file));
      using parsed = api.createSourceFile(file, readFileSync(file, 'utf8'));

      members = new Map();

      for (const node of parsed.sourceFile.statements) {
        if (isEnumDeclaration(node) && Object.values(enums).includes(node.name.text)) {
          members.set(node.name.text, new Set(node.members.flatMap(member => member.initializer && isStringLiteral(member.initializer) ? [member.initializer.text] : [])));
        }
      }
    }

    return members === null || members.get(enums[kind])?.has(id) === true;
  };
}

async function files(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') {
      throw error;
    }

    return [];
  });
  const found: string[] = [];

  for (const entry of entries) {
    const file = path.join(directory, entry.name);

    if (entry.isDirectory()) {
      found.push(...await files(file));
    } else if (entry.isFile() && entry.name.endsWith('.json')) {
      found.push(file);
    }
  }

  return found.sort();
}

function checkHandlers(value: unknown, owner: string, required: Set<string>, label: string): void {
  if (Array.isArray(value)) {
    for (const child of value) {
      checkHandlers(child, owner, required, label);
    }

    return;
  }

  if (!value || typeof value !== 'object') {
    return;
  }

  const node = value as Record<string, unknown>;
  const handler = node.condition ?? node.function;

  if (typeof handler === 'string' && handler.includes(':')) {
    const provider = handler.split(':')[0];

    if (provider !== owner && provider !== 'core' && provider !== 'minecraft' && !required.has(provider)) {
      throw new Error(`${label}: loot handler '${handler}' requires '${provider}' in the manifest dependencies of '${owner}'.`);
    }
  }

  let children = ['pools', 'entries', 'children', 'conditions', 'functions', 'modify_drops'];

  if (node.condition !== undefined) {
    children = node.condition === 'core:not' ? ['term'] : ['core:all_of', 'core:any_of'].includes(String(node.condition)) ? ['terms'] : [];
  } else if (node.function !== undefined) {
    children = node.function === 'core:filtered' ? ['conditions', 'on_pass', 'on_fail'] : ['conditions'];
  }

  for (const field of children) {
    checkHandlers(node[field], owner, required, label);
  }
}

/** Provide a native inventory for calls to this pack's loot handlers. */
export async function emitLootTransfer(packPath: string, namespace: string): Promise<void> {
  // Only a native inventory can hand an arbitrary Bedrock stack to another script realm losslessly.
  const dir = path.join(packPath, 'entities', namespace);

  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, '__core_loot_transfer_v1.json'), JSON.stringify({
    'format_version': '1.21.0',
    'minecraft:entity': {
      description: { identifier: namespace + ':__core_loot_transfer_v1', is_spawnable: false, is_summonable: true },
      component_groups: { 'core:expire': { 'minecraft:instant_despawn': {} } },
      components: {
        'minecraft:inventory': { inventory_size: 2, container_type: 'inventory', private: true },
        'minecraft:collision_box': { width: 0, height: 0 }, 'minecraft:physics': { has_gravity: false, has_collision: false },
        'minecraft:damage_sensor': { triggers: [{ cause: 'all', deals_damage: false }] },
        'minecraft:transient': {}, 'minecraft:timer': { time: 60, looping: false, time_down_event: { event: 'core:expire', target: 'self' } },
      },
      events: { 'core:expire': { add: { component_groups: ['core:expire'] } } },
    },
  }), { flag: 'wx' });
}

/** Discover the three reserved definition folders and native tables at every other path. */
export async function collectLoot(context: BuildContext, packId: string, packPath: string, namespace: unknown, publisher: string | undefined, scripted: boolean, dependencies?: unknown): Promise<LootArtifact | undefined> {
  const root = path.join(packPath, 'loot_tables');
  const inputs: string[] = [];
  const data: Partial<Record<Category, unknown[]>> = {};
  const ids = new Set<string>();
  const fragments: Parameters<typeof scriptEntries>[3] = [];
  const tables: Parameters<typeof prepareExplicitToolTables>[0] = new Map();
  const required = new Set<string>(Array.isArray(dependencies) ? dependencies.flatMap(entry => typeof entry?.namespace === 'string' ? [entry.namespace] : []) : []);
  const dependency = (file: string) => context.registerDependency(path.join(context.projectRoot, path.relative(context.stagedRoot, file)));

  let support: LootSupport | undefined;

  dependency(root);

  for (const file of await files(root)) {
    const relative = path.relative(root, file).replaceAll('\\', '/');
    const folder = relative.split('/')[0] as Folder;
    const category = folders.includes(folder) ? folder : 'tables';
    const label = `Pack ${packId} loot_tables/${relative}`;
    let parsed: unknown;

    try {
      parsed = parsePackJson(await readFile(file, 'utf8'));
    } catch (error) {
      throw new Error(`${label}: ${String(error)}`, { cause: error });
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`${label}: expected a loot document`);
    }

    const value = parsed as Record<string, unknown>;
    const scriptedAlternatives = scripted && Boolean(publisher) && typeof namespace === 'string' && !usesNativeAlternatives(value);
    const extended = category !== 'tables' || value.id !== undefined || hasLootExtensions(value, scriptedAlternatives);

    if (!scripted || !publisher || typeof namespace !== 'string') {
      if (extended) {
        throw new Error(`${label}: extended loot requires a scripted pack with a manifest namespace and @bedrock-core/server-runtime/loot/publish.`);
      }

      continue;
    }

    if (!support) {
      const file = createRequire(publisher).resolve('@bedrock-core/server-runtime/loot/support.json');

      context.registerDependency(file);
      support = JSON.parse(await readFile(file, 'utf8')) as LootSupport;
      support.hasNativeComponent = nativeComponentCheck(context, publisher);
    }

    const tablePath = relative.slice(0, -5);
    const id = value.id ?? (category === 'tables' ? namespace + ':' + tablePath : undefined);

    if (typeof id !== 'string' || !lootId.test(id) || !id.startsWith(namespace + ':') || namespace === 'minecraft') {
      if (!extended) {
        continue;
      }

      throw new Error(`${label}: expected a namespaced loot ID in the owning manifest namespace`);
    }

    const key = category + '/' + id;

    checkHandlers(value, namespace, required, label);

    if (ids.has(key)) {
      throw new Error(`${label}: duplicate ${category} ID '${id}'`);
    }

    ids.add(key);
    dependency(file);
    inputs.push(file);
    let record: Record<string, unknown> = value;

    if (category === 'tables') {
      const projected = extended ? projectLootTable(value, id, tablePath, label, fragments, support) : undefined;
      const native = nativeLootConditions(projected?.native ?? value);

      if (native !== value) {
        await writeFile(file, JSON.stringify(native, null, 2));
      }

      record = projected ? { ...projected.plan } : { id, path: tablePath, steps: [] };
      const includes = includedLootPaths(value);

      if (includes.length) {
        record.includes = includes;
      }

      tables.set(tablePath, { id, document: value, record, label });
    } else {
      if (category !== 'modifiers') {
        checkScriptConditions(value.conditions, label, support, category === 'predicates');
      }

      if (category === 'item_modifiers') {
        checkScriptFunctions(value.functions, label, support);
      }

      if (category === 'modifiers') {
        const target = value.target;
        const source = target && typeof target === 'object' && 'source' in target ? target.source : undefined;

        if (typeof source !== 'string' || !modifierSources.has(source)) {
          throw new Error(`${label}: unsupported loot source '${source}'. Use entity_death, entity_drop, block_break or entity_equipment.`);
        }

        const policy = source === 'block_break' ? support : { ...support, conditions: { ...support.conditions, ...support.entityConditions } };
        const field = source === 'block_break' ? 'block' : 'entity';
        const selected = (target as Record<string, unknown>)[field];

        if (selected && typeof selected === 'object' && !Array.isArray(selected) && 'has_component' in selected && Object.keys(selected).length === 1) {
          checkComponent(field === 'entity' ? 'this' : 'block', selected.has_component, label, policy);
        } else if (typeof selected !== 'string' || !lootId.test(selected)) {
          throw new Error(`${label}: target.${field} requires a namespaced ID or { has_component: component ID }.`);
        }

        checkScriptConditions(value.conditions, label, policy);

        if (source === 'entity_equipment') {
          const equipment = target as Record<string, unknown>;

          if (equipment.entity === 'minecraft:player'
            || (equipment.item !== undefined && (typeof equipment.item !== 'string' || !lootId.test(equipment.item)))) {
            throw new Error(`${label}: entity_equipment requires a mob target and an optional namespaced item to replace.`);
          }

          if (typeof equipment.slot !== 'string' || !Object.hasOwn(support.equipmentSlots, equipment.slot)
            || typeof value.table !== 'string' || !lootId.test(value.table)
            || value.pools !== undefined || value.modify_drops !== undefined) {
            throw new Error(`${label}: entity_equipment requires an equipment slot and the public ID of a native gear table. Put loot pools in that table.`);
          }
        }

        if (source === 'block_break' && value.modify_drops !== undefined) {
          throw new Error(`${label}: block_break supports bonus pools only. Bedrock does not expose the dropped stacks.`);
        }

        if (Array.isArray(value.modify_drops)) {
          for (const change of value.modify_drops) {
            checkScriptConditions(change.conditions, label, policy);
            checkScriptFunctions(change.functions, label, policy);
          }
        }

        if (Array.isArray(value.pools)) {
          record = { ...value, pools: value.pools.map((pool) => {
            checkScriptConditions(pool.conditions, label, policy);

            return { ...pool, entries: scriptEntries(pool.entries, namespace, label, fragments, policy) };
          }) };
        }
      }

      context.excludeFromExport?.(file);
    }

    (data[category] ??= []).push(record);
  }

  if (!inputs.length || !support) {
    return undefined;
  }

  prepareExplicitToolTables(tables, String(namespace), fragments, support);

  for (const fragment of new Map(fragments.map(fragment => [fragment.id, fragment])).values()) {
    const file = path.join(root, fragment.path + '.json');

    if (ids.has('tables/' + fragment.id)) {
      throw new Error(`Pack ${packId}: generated table ID conflicts with '${fragment.id}'`);
    }

    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(nativeLootConditions(fragment.document)), { flag: 'wx' });
    (data.tables ??= []).push({ id: fragment.id, path: fragment.path, steps: fragment.steps ?? [] });
  }

  const module = path.join(context.generatedDir, 'loot', packId, 'register.ts');
  const revision = JSON.stringify(data);

  await mkdir(path.dirname(module), { recursive: true });
  await writeFile(module, `import { registerGeneratedPackLoot } from '@bedrock-core/server-runtime/loot/publish';\nregisterGeneratedPackLoot(${JSON.stringify(namespace)}, ${JSON.stringify(revision)});\n`);

  return { module, revision, inputs };
}
