import { documentCategory } from '../../validation/src/document-types.ts';
import type { Seed } from './seeds.ts';

type Field = string | number;
type TypeOutcome = 'accept' | 'reject';

export interface FixtureCase extends Seed {
  category: string;
  batch: string;
  pointer: string;
  mutation: string;
  expectedTypes?: TypeOutcome;
  expectedCreatorError?: string | null;
}

const creatorControls = new Set([
  'blocks/counter.json', 'items/token.json', 'entities/critter.json', 'recipes/token.json', 'loot_tables/token.json',
]);

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function paths(value: unknown, parent: readonly Field[] = []): Field[][] {
  if (Array.isArray(value)) {
    const indexes = value.length > 1 ? [0, value.length - 1] : value.length ? [0] : [];

    return [parent.slice(), ...indexes.flatMap(index => paths(value[index], [...parent, index]))];
  }

  if (isObject(value)) {
    return [parent.slice(), ...Object.keys(value).sort().flatMap(key => paths(value[key], [...parent, key]))];
  }

  return [parent.slice()];
}

function read(root: unknown, path: readonly Field[]): unknown {
  let value = root;

  for (const field of path) {
    if (value === null || typeof value !== 'object' || !Object.hasOwn(value, field)) {
      throw new Error('Missing fixture field: ' + pointer(path));
    }

    value = (value as Record<Field, unknown>)[field];
  }

  return value;
}

function pointer(path: readonly Field[]): string {
  return path.map(field => '/' + String(field).replaceAll('~', '~0').replaceAll('/', '~1')).join('');
}

function replace(seed: FixtureCase, path: readonly Field[], value: unknown, attributes: Partial<FixtureCase>): FixtureCase {
  const document = structuredClone(seed.document);
  const object = read(document, path.slice(0, -1)) as Record<Field, unknown>;
  const field = path.at(-1)!;

  if (value === undefined) {
    delete object[field];
  } else {
    object[field] = value;
  }

  return { ...seed, ...attributes, document, pointer: pointer(path) };
}

function wrongType(value: unknown): unknown {
  if (typeof value === 'string') {
    return false;
  }

  return typeof value === 'number' || typeof value === 'boolean' ? { invalid: [] } : 17;
}

/** Separate one-field changes so each pack contains one variant of each logical document. */
export function fixtureCases(seeds: readonly Seed[], engine: string, variants: number): FixtureCase[] {
  const controls = seeds.map((seed): FixtureCase => ({
    ...seed, category: documentCategory(seed.kind, seed.file), batch: 'control', mutation: 'unchanged', pointer: '', expectedTypes: 'accept',
    expectedCreatorError: seed.kind === 'behavior' && creatorControls.has(seed.file) ? null : undefined,
  }));
  const cases = [...controls];

  for (const control of controls) {
    const candidates = paths(control.document).filter(parts => parts.length)
      .sort((a, b) => a.length - b.length || pointer(a).localeCompare(pointer(b), 'en'));
    const count = Math.min(variants, candidates.length);

    for (let index = 0; index < count; index++) {
      const field = candidates[count === 1 ? candidates.length - 1 : Math.round(index * (candidates.length - 1) / (count - 1))];

      cases.push(replace(control, field, wrongType(read(control.document, field)), {
        batch: 'wrong-type-' + (index + 1), mutation: 'wrong-type', expectedTypes: undefined, expectedCreatorError: undefined,
      }));
    }

    const property = candidates.findLast(path => typeof path.at(-1) === 'string');

    if (property) {
      cases.push(replace(control, property, undefined, {
        batch: 'omit-field', mutation: 'omit-field', expectedTypes: undefined, expectedCreatorError: undefined,
      }));
    }
  }

  function contract(file: string, name: string, field: readonly Field[], value: unknown, expectedTypes: TypeOutcome, expectedCreatorError?: string | null) {
    const seed = controls.find(entry => entry.kind === 'behavior' && entry.file === file);

    if (!seed) {
      throw new Error('Missing fixture control: ' + file);
    }

    cases.push(replace(seed, field, value, { batch: name, mutation: name, expectedTypes, expectedCreatorError }));
  }

  const values = ['minecraft:block', 'description', 'states', 'types_fixture:level'];

  contract('blocks/counter.json', 'future-format', ['format_version'], engine.split('.').slice(0, 2).join('.') + '.9999', 'accept', 'FORMATVER');
  contract('blocks/counter.json', 'missing-block-id', ['minecraft:block', 'description', 'identifier'], undefined, 'reject');
  contract('blocks/counter.json', 'block-state-limit', values, Array.from({ length: 16 }, (_, index) => index), 'accept', null);
  contract('blocks/counter.json', 'too-many-block-states', values, Array.from({ length: 17 }, (_, index) => index), 'reject');
  contract('blocks/counter.json', 'string-block-states', values, ['idle', 'active'], 'accept', null);
  contract('loot_tables/token.json', 'loot-entry-weight', ['pools', 0, 'entries', 0, 'weight'], 'heavy', 'reject');
  contract('loot_tables/token.json', 'fixed-loot-rolls', ['pools', 0, 'rolls'], 2, 'accept', null);
  contract('entities/critter.json', 'entity-health', ['minecraft:entity', 'components', 'minecraft:health', 'max'], 'full', 'reject');
  contract('recipes/token.json', 'recipe-result-count', ['minecraft:recipe_shapeless', 'result', 'count'], 'many', 'reject');
  contract('worldgen/processors/site.json', 'processor-limit', ['minecraft:processor_list', 'processors', 0, 'limit', 'max_inclusive'], 'many', 'reject');
  contract('item_catalog/crafting_item_catalog.json', 'empty-item-catalog', ['minecraft:crafting_items_catalog', 'categories'], [], 'reject');

  return cases;
}
