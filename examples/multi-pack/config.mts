import { defineConfig } from '@bedrock-core/builder';

defineConfig({
  profiles: {
    default: {
      packs: {
        gameplay: { input: './packs/gameplay', output: './dist/gameplay', scripts: { sourcemap: true } },
        extraGameplay: { input: './packs/extra', output: './dist/extraGameplay', scripts: { sourcemap: true } },
      },
    },
  },
});
