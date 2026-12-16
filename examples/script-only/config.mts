import { defineConfig } from '@bedrock-core/builder';

defineConfig({
  profiles: {
    default: {
      packs: {
        behaviorPack: { input: './packs/BP', output: './dist/behaviorPack' },
      },
    },
    tests: {
      packs: {
        behaviorPack: { input: './packs/BP', output: './dist/tests/behaviorPack', manifest: 'manifest.test.json' },
      },
    },
  },
});
