import { defineConfig } from '@bedrock-core/builder';
import { generator } from '@bedrock-core/builder-generator';

const plugins = [generator({ tsconfig: 'tsconfig.tools.json' })];

defineConfig({
  profiles: {
    default: {
      plugins,
      packs: {
        gameplay: { input: './packs/gameplay', output: './dist/gameplay', scripts: { tsconfig: 'tsconfig.json', sourcemap: true } },
      },
    },
  },
});
