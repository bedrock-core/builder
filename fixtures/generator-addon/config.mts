import { defineConfig } from '@bedrock-core/builder';
import { generator } from '@bedrock-core/builder-generator';

defineConfig({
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
