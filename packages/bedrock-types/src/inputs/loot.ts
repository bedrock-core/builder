import { parse, type ParseError } from 'jsonc-parser';
import { compareVersions } from '../releases.ts';
import { object } from '../schema/normalize.ts';
import { readSampleEntries } from './metadata.ts';

export type LootKind = 'condition' | 'function';
export interface BindingType { name: string; element_type?: BindingType }

export interface LootBinding {
  name: string;
  base_types: { name: string }[];
  properties: { name: string; type: BindingType }[];
}

export interface LootInputs {
  samples: Record<LootKind, Map<string, Set<string>>>;
  bindings: Record<LootKind, LootBinding[]>;
  equipmentSlots: string[];
}

function observe(value: unknown, samples: LootInputs['samples']): void {
  if (Array.isArray(value)) {
    value.forEach(child => observe(child, samples));

    return;
  }

  const node = object(value);

  if (!node) {
    return;
  }

  for (const kind of ['condition', 'function'] as const) {
    const children = node[kind + 's'];

    if (!Array.isArray(children)) {
      continue;
    }

    for (const child of children) {
      const item = object(child);

      if (!item || typeof item[kind] !== 'string') {
        continue;
      }

      const id = item[kind].replace(/^minecraft:/, '');
      const fields = samples[kind].get(id) ?? new Set<string>();

      for (const key of Object.keys(item)) {
        if (key !== kind) {
          fields.add(key);
        }
      }

      samples[kind].set(id, fields);
    }
  }

  Object.values(node).forEach(child => observe(child, samples));
}

/** Read the authoring examples, stable Script API and command arguments from the same game release. */
export async function readLootInputs(archive: string): Promise<LootInputs> {
  const input: LootInputs = { samples: { condition: new Map(), function: new Map() }, bindings: { condition: [], function: [] }, equipmentSlots: [] };
  const commandFile = 'metadata/command_modules/mojang-commands.json';
  const bindingFile = /^metadata\/script_modules\/@minecraft\/server(?:-bindings)?_(\d+\.\d+\.\d+)\.json$/;
  const sampleFile = /^behavior_pack\/(?:loot_tables|trading)\/.+\.json$/;
  let latest = '';
  let classes: LootBinding[] | undefined;

  await readSampleEntries(archive, name => name === commandFile || bindingFile.test(name) || sampleFile.test(name), (name, bytes) => {
    const version = bindingFile.exec(name)?.[1];

    if (version) {
      if (!latest || compareVersions(version, latest) > 0) {
        const module: { classes?: LootBinding[] } = JSON.parse(bytes.toString('utf8'));

        if (Array.isArray(module.classes)) {
          latest = version;
          classes = module.classes;
        }
      }
    } else if (name === commandFile) {
      const commands: { command_enums: { name: string; values: { value: string }[] }[] } = JSON.parse(bytes.toString('utf8'));
      const slots = commands.command_enums.find(entry => entry.name === 'EntityEquipmentSlot');

      input.equipmentSlots = slots?.values.map(entry => entry.value).sort() ?? [];
    } else {
      const errors: ParseError[] = [];
      const sample: unknown = parse(bytes.toString('utf8').replace(/^\uFEFF/, ''), errors, { allowTrailingComma: true });

      if (errors.length) {
        throw new Error('Invalid vanilla loot sample: ' + name);
      }

      observe(sample, input.samples);
    }
  });

  if (!classes || !input.equipmentSlots.length || !input.samples.condition.size || !input.samples.function.size) {
    throw new Error('Missing loot samples, stable Script API bindings or EntityEquipmentSlot command metadata');
  }

  for (const kind of ['condition', 'function'] as const) {
    const base = kind === 'condition' ? 'LootItemCondition' : 'LootItemFunction';

    input.bindings[kind] = classes.filter(binding => binding.base_types.some(type => type.name === base));

    if (!input.bindings[kind].length) {
      throw new Error('Missing Script API subclasses of ' + base);
    }
  }

  return input;
}
