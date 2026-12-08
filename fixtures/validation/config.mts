import { defineConfig } from '../../src/index.ts';
import { generator } from '@bedrock-core/builder-generator';
import { validation } from '@bedrock-core/builder-validation';

export default defineConfig({
  packs: { gameplay: 'packs/BP' },
  plugins: [validation({ mode: 'strict' }), generator()],
});
