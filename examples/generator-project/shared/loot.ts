import type { LootTableDocument } from '@bedrock-core/bedrock-types';

export function createLootTable(item: string): LootTableDocument {
  return {
    pools: [
      {
        rolls: 1,
        entries: [
          { type: 'item', name: item },
        ],
      },
    ],
  };
}
