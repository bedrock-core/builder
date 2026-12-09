import { defineConfig } from '../../src/index.ts';
import { generator } from '@bedrock-core/builder-generator';
import { validation } from '@bedrock-core/builder-validation';

export default defineConfig({
  profiles: {
    default: {
      packs: {
        gameplay: { input: 'packs/BP', output: 'dist/gameplay' },
      },
      plugins: [validation({ mode: 'strict' }), generator()],
    },
  },
});
