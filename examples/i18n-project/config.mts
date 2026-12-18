import { defineConfig } from '@bedrock-core/builder';
import { i18n } from '@bedrock-core/i18n/builder';

const plugins = [i18n()];

defineConfig({
  profiles: {
    default: {
      plugins,
      packs: {
        gameplay: { input: './packs/gameplay', output: './dist/gameplay', scripts: { tsconfig: 'tsconfig.json' } },
        visuals: { input: './packs/visuals', output: './dist/visuals', scripts: { tsconfig: 'tsconfig.json' } },
      },
    },
  },
});
