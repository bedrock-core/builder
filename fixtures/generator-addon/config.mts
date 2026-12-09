import { defineConfig } from '../../src/index.ts';
import { generator } from '@bedrock-core/builder-generator';

export default defineConfig({
  profiles: {
    default: {
      packs: {
        BP: { input: 'packs/BP', output: 'dist/BP' },
        RP: { input: 'packs/RP', output: 'dist/RP' },
      },
      plugins: [generator()],
    },
  },
});
