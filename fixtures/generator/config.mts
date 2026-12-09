import { defineConfig } from '../../src/index.ts';
import { generator } from '@bedrock-core/builder-generator';

export default defineConfig({
  profiles: {
    default: {
      packs: {
        gameplay: { input: 'packs/gameplay', output: 'dist/gameplay' },
      },
      plugins: [generator()],
    },
  },
});
