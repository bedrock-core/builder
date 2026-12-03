import { appendFile, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { BindingType, LootInputs, LootKind } from '../inputs/loot.ts';
import { object, type SchemaNode } from '../schema/normalize.ts';

const classIds: Readonly<Record<string, string>> = {
  EnchantRandomEquipmentFunction: 'enchant_random_gear',
  EntityHasMarkVariantCondition: 'has_mark_variant',
  EntityHasVariantCondition: 'has_variant',
  SetOminousBottleFunction: 'set_ominous_bottle_amplifier',
  SetSpawnEggFunction: 'set_actor_id',
  SmeltItemFunction: 'furnace_smelt',
  SpecificEnchantFunction: 'specific_enchants',
};

const fieldNames: Readonly<Record<string, readonly string[]>> = {
  'RandomDifficultyChanceCondition.chances': ['default_chance', 'peaceful', 'easy', 'normal', 'hard'],
  'MatchToolCondition.itemName': ['item'],
  'MatchToolCondition.itemTagsAll': ['minecraft:match_tool_filter_all'],
  'MatchToolCondition.itemTagsAny': ['minecraft:match_tool_filter_any'],
  'MatchToolCondition.itemTagsNone': ['minecraft:match_tool_filter_none'],
  'SpecificEnchantFunction.enchantments': ['enchants'],
};

function snakeCase(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
}

function scalarSchema(type: BindingType): SchemaNode | undefined {
  switch (type.name) {
    case 'string': return { type: 'string' };
    case 'bool': case 'boolean': return { type: 'boolean' };
    case 'int32': return { type: 'integer' };
    case 'float': case 'double': return { type: 'number' };

    case 'array': {
      const items = type.element_type && scalarSchema(type.element_type);

      return items && { type: 'array', items };
    }

    default: return undefined;
  }
}

function namedPayloads(
  schema: SchemaNode,
  fields: SchemaNode,
  kind: LootKind,
  corrections: Record<string, Record<string, SchemaNode | true>>,
  inputs: LootInputs,
): SchemaNode {
  const ids = new Set([...inputs.samples[kind].keys(), ...Object.keys(corrections)]);
  const variants = new Map([...ids].map(id => [id, { ...corrections[id] }]));

  for (const binding of inputs.bindings[kind]) {
    const id = classIds[binding.name] ?? snakeCase(binding.name.replace(/(?:Function|Condition)$/, '').replace(/^SetItem/, 'Set'));
    const payload = variants.get(id);

    if (!payload) {
      throw new Error('Review the authored loot ID for Script API class ' + binding.name);
    }

    for (const property of binding.properties) {
      const aliases = fieldNames[binding.name + '.' + property.name];

      for (const key of aliases ?? [snakeCase(property.name)]) {
        const reviewed = payload[key];
        const sdkField = object(fields[key]);

        if (!reviewed && !sdkField && !aliases && !inputs.samples[kind].get(id)?.has(key)) {
          throw new Error(`Review authored field for ${binding.name}.${property.name}`);
        }

        const shape = (reviewed === true ? undefined : reviewed) ?? sdkField ?? scalarSchema(property.type);

        if (!shape) {
          throw new Error(`Missing authored shape for ${binding.name}.${property.name} (${id}.${key})`);
        }

        payload[key] = shape;
      }
    }
  }

  for (const [id, keys] of inputs.samples[kind]) {
    const payload = variants.get(id)!;

    for (const key of keys) {
      const shape = payload[key] ?? object(fields[key]);

      if (!shape) {
        throw new Error(`Missing schema for vanilla loot ${kind} '${id}' field '${key}'`);
      }

      payload[key] = shape;
    }
  }

  for (const [id, payload] of variants) {
    for (const [field, shape] of Object.entries(payload)) {
      if (shape === true) {
        throw new Error(`Missing Script API binding for ${id}.${field}`);
      }
    }
  }

  return {
    title: schema.title,
    description: schema.description,
    anyOf: [...ids].sort().map(id => ({
      type: 'object',
      properties: {
        [kind]: { enum: kind === 'function' ? [id, 'minecraft:' + id] : [id] }, ...variants.get(id),
        ...(kind === 'function' ? { conditions: fields.conditions } : {}),
      },
      required: [kind], additionalProperties: false,
    })),
  };
}

/** Combine authored schemas, observed wire fields and the release's Script API bindings. */
export async function normalizeLootTables(source: string, inputs: LootInputs): Promise<void> {
  const directory = path.join(source, 'schemas/bp/loot_tables');
  const file = path.join(directory, 'loot_loot_function.schema.json');
  const schema = JSON.parse(await readFile(file, 'utf8')) as SchemaNode;
  const fields = object(schema.properties);
  const data = object(fields?.data);
  const damage = object(fields?.damage);
  const levels = object(fields?.levels);

  if (!fields || !data || !damage || !levels) {
    throw new Error('Missing upstream loot function fields');
  }

  const number = { type: 'number' };
  const add = { type: 'boolean' };
  const string = { type: 'string' };
  const scalarOrRange = (range: SchemaNode): SchemaNode => ({ anyOf: [number, range] });
  const range = { type: 'object', properties: { min: number, max: number } };
  const enchantment = {
    type: 'object',
    properties: {
      id: { type: 'string' },
      level: { anyOf: [number, range, { type: 'array', items: number, minItems: 2, maxItems: 2 }] },
    },
    required: ['id'],
  };
  // A true field uses the Script API's scalar or array type for its documented JSON property.
  const variants: Record<string, Record<string, SchemaNode | true>> = {
    set_count: { add },
    set_name: { name: true },
    set_lore: { lore: true },
    set_actor_id: {},
    trader_material_type: {},
    set_data: { data: scalarOrRange(data) },
    set_damage: { add, damage: scalarOrRange(damage) },
    enchant_with_levels: { levels: scalarOrRange(levels) },
    specific_enchants: { enchants: { type: 'array', items: { anyOf: [{ type: 'string' }, enchantment] } } },
    set_ominous_bottle_amplifier: { amplifier: scalarOrRange(range) },
    set_banner_details: {
      type: { enum: [0, 1, 'default', 'illager_captain'] },
      base_color: string,
      patterns: { type: 'array', maxItems: 6, items: { type: 'object', properties: { color: string, pattern: string }, required: ['color', 'pattern'] } },
    },
    set_book_contents: { author: true, title: true, pages: true },
    fill_container: { loot_table: true },
    random_block_state: { block_state: true, values: scalarOrRange(range) },
    set_stew_effect: {
      effects: { type: 'array', items: { type: 'object', properties: { id: { type: 'integer' } }, required: ['id'] } },
    },
    looting_enchant: { limit: number },
    enchant_book_for_trading: {
      base_cost: number, base_random_cost: number, per_level_cost: number, per_level_random_cost: number,
      enchantments: {
        type: 'array',
        items: {
          type: 'object',
          properties: { name: string, min: { type: 'integer' }, max: { type: 'integer' } },
          required: ['name', 'min', 'max'],
        },
      },
    },
    random_aux_value: { values: scalarOrRange(range) },
  };
  const conditionsFile = path.join(directory, 'loot_loot_condition.schema.json');
  const conditions = JSON.parse(await readFile(conditionsFile, 'utf8')) as SchemaNode;
  const conditionFields = object(conditions.properties);
  const entryFile = path.join(directory, 'loot_loot_entry.schema.json');
  const entry = JSON.parse(await readFile(entryFile, 'utf8')) as SchemaNode;
  const entryFields = object(entry.properties);
  const poolFile = path.join(directory, 'loot_loot_pool.schema.json');
  const { title, description, ...populatedPool } = JSON.parse(await readFile(poolFile, 'utf8')) as SchemaNode;
  const emptyPool = {
    type: 'object', additionalProperties: false,
    tsType: 'Record<string, never> & { entries?: never }',
  };

  if (!conditionFields || !entryFields) {
    throw new Error('Missing upstream loot condition or entry fields');
  }

  const toolRange = { anyOf: [{ type: 'integer' }, { type: 'object', properties: {
    range_min: { type: 'integer' }, range_max: { type: 'integer' },
  } }] };
  const conditionVariants = {
    match_tool: {
      count: toolRange, durability: toolRange,
      enchantments: { type: 'array', items: { type: 'object', properties: { enchantment: string, levels: toolRange }, required: ['enchantment'] } },
    },
    bool_property: { value: { type: 'boolean' }, domain: string },
    biome_has_tag: { tag: string, operator: string },
  };

  entryFields.quality = { type: 'integer', description: 'Adjusts the entry weight based on player luck.' };
  await Promise.all([
    writeFile(file, JSON.stringify(namedPayloads(schema, fields, 'function', variants, inputs))),
    writeFile(conditionsFile, JSON.stringify(namedPayloads(conditions, conditionFields, 'condition', conditionVariants, inputs))),
    writeFile(entryFile, JSON.stringify(entry)),
    writeFile(poolFile, JSON.stringify({ title, description, anyOf: [populatedPool, emptyPool] })),
  ]);
}

export async function emitLootTypes(output: string, slots: string[]): Promise<void> {
  const maps = (['Condition', 'Function'] as const).map((name) => {
    const kind = name.toLowerCase();

    return [
      `/** JSON payload for each unprefixed native loot ${kind} ID. */`,
      `export type NativeLoot${name}Map = {`,
      `  [Node in Loot${name} as Exclude<Node['${kind}'], \`minecraft:\${string}\`>]:`,
      `    Exclude<keyof Node, '${kind}'> extends never ? Record<string, never> : Omit<Node, '${kind}'>;`,
      '};',
    ].join('\n');
  });

  await appendFile(path.join(output, 'loot/table.d.ts'), [
    '', ...maps, '/** Slot names accepted by Bedrock entity equipment commands. */\n'
    + 'export type EntityEquipmentSlot = ' + slots.map(slot => JSON.stringify(slot)).join(' | ') + ';', '',
  ].join('\n\n'));
}
