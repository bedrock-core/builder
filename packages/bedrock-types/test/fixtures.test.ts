import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixtureCases } from '../fixtures/cases.ts';
import { authored } from '../fixtures/seeds.ts';

test('fixture generation is repeatable and leaves the input documents intact', () => {
  const engine = '1.26.60';
  const seeds = authored(engine);
  const original = structuredClone(seeds);
  const cases = fixtureCases(seeds, engine, 8);

  assert.deepEqual(cases, fixtureCases(seeds, engine, 8));
  assert.deepEqual(seeds, original);
  assert.equal(new Set(cases.map(({ kind, file, batch }) => [batch, kind, file].join('/'))).size, cases.length);
  assert.equal(cases.filter(({ batch }) => batch === 'control').length, seeds.length);

  const blockCases = cases.filter(({ file }) => file === 'blocks/counter.json');

  assert.equal(blockCases.filter(({ mutation }) => mutation === 'wrong-type').length, 8);
  assert.ok(blockCases.some(({ pointer }) => pointer === '/minecraft:block/description/states/types_fixture:level/2'));
});

test('fixture contracts specify version and nested field outcomes independently of the compiler', () => {
  const engine = '1.27.0';
  const cases = fixtureCases(authored(engine), engine, 1);
  const future = cases.find(({ batch }) => batch === 'future-format');
  const loot = cases.find(({ batch }) => batch === 'loot-entry-weight');

  assert.equal(future?.expectedTypes, 'accept');
  assert.equal(future?.expectedCreatorError, 'FORMATVER');
  assert.equal((future?.document as { format_version: string }).format_version, '1.27.9999');
  assert.equal(loot?.expectedTypes, 'reject');
  assert.equal(loot?.pointer, '/pools/0/entries/0/weight');
  assert.equal(cases.find(({ batch }) => batch === 'block-state-limit')?.expectedTypes, 'accept');
  assert.equal(cases.find(({ batch }) => batch === 'too-many-block-states')?.expectedTypes, 'reject');
});
