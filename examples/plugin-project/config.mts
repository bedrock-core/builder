import { defineConfig } from '@bedrock-core/builder';
import items from './plugins/items.ts';

const plugins = [items];

defineConfig({
  profiles: {
    default: {
      plugins,
      packs: {
        behaviorPack: { input: './packs/BP', output: './dist/behaviorPack' },
      },
    },
  },
});
