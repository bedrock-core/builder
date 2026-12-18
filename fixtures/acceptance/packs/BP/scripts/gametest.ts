import { ItemStack } from '@minecraft/server';
import { register, type Test } from '@minecraft/server-gametest';
import { loot, manifest } from './main';

function check(name: string, run: (test: Test) => void): void {
  register('builder_acceptance', name, run)
    .structureName('builder_acceptance:empty')
    .tag('builder_acceptance')
    .maxTicks(80);
}

check('generated_item_loads', (test) => {
  const item = new ItemStack('builder_acceptance:token');

  test.assert(item.typeId === 'builder_acceptance:token', 'Generated item must be registered by the engine');
  test.assert(item.maxAmount === 64, 'Generated component must control the item stack');
  test.succeed();
});

check('compiled_content_resolves', (test) => {
  test.assert(loot.pools[0].entries[0].name === 'minecraft:apple', 'Imported generated loot data must match its template');
  test.assert(manifest.namespace === 'builder_acceptance', 'The script must retain its authored manifest namespace');
  test.succeed();
});
