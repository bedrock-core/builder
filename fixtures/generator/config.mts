import { defineConfig } from '@bedrock-core/builder';
import { generator } from '@bedrock-core/builder-generator';

defineConfig({
  profiles: {
    default: {
      packs: {
        gameplay: { input: 'packs/gameplay', output: 'dist/gameplay' },
      },
      plugins: [generator()],
    },
  },
});
