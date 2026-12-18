import { defineConfig } from '@bedrock-core/builder';
import filter from './filters/main.ts';

const plugins = [filter];

defineConfig({
  profiles: {
    default: {
      plugins,
      packs: {
        visuals: { input: './packs/RP', output: './build/RP' },
      },
    },
  },
});
