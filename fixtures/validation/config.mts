import { defineConfig } from '@bedrock-core/builder';
import { generator } from '@bedrock-core/builder-generator';
import { validation } from '@bedrock-core/builder-validation';

defineConfig({
  profiles: {
    default: {
      packs: {
        gameplay: { input: 'packs/BP', output: 'dist/gameplay' },
      },
      plugins: [validation({ mode: 'strict' }), generator()],
    },
  },
});
