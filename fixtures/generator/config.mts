import { defineConfig } from '../../src/index.ts';
import { generator } from '@bedrock-core/builder-generator';

export default defineConfig({
  packs: { gameplay: 'packs/gameplay' },
  plugins: [generator()],
});
