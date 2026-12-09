import { defineConfig } from '../../src/index.ts';
import { generator } from '@bedrock-core/builder-generator';

export default defineConfig({
  profiles: {
    default: {
      plugins: [generator({ include: 'packs/*/data/*.ts' })],
      packs: {
        gameplay: {
          input: 'packs/gameplay',
          output: 'dist/gameplay',
          scripts: {
            tsconfig: 'tsconfig.test.json',
            sourcemap: true,
            generatedImports: { 'generated-settings': 'generator:gameplay:data/settings.json' },
          },
        },
        companion: {
          input: 'packs/companion',
          output: 'dist/companion',
          scripts: {
            generatedImports: { 'generated-settings': 'generator:companion:data/settings.json' },
          },
        },
        resources: {
          input: 'packs/resources',
          output: 'dist/resources',
          scripts: { tsconfig: 'tsconfig.resources.json' },
        },
      },
    },
  },
});
