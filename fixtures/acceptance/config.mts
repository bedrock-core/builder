import { defineConfig } from '@bedrock-core/builder';
import { generator } from '@bedrock-core/builder-generator';

const scripts = { generatedImports: { 'generated-loot': 'generator:logic:loot_tables/drop.json' } };

defineConfig({
  profiles: {
    default: {
      plugins: [generator()],
      packs: {
        logic: { input: './packs/BP', output: './dist/default/BP', scripts },
        assets: { input: './packs/RP', output: './dist/default/RP' },
        theme: { input: './packs/theme', output: './dist/default/theme' },
      },
    },
    test: {
      plugins: [generator()],
      packs: {
        logic: { input: './packs/BP', output: './dist/test/BP', manifest: 'manifest.test.json', scripts },
        assets: { input: './packs/RP', output: './dist/test/RP' },
        theme: { input: './packs/theme', output: './dist/test/theme' },
      },
    },
  },
});
