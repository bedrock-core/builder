import { defineConfig } from '../../src/index.ts';
import { generator } from '@bedrock-core/builder-generator';

export default defineConfig({
  packs: { BP: 'packs/BP', RP: 'packs/RP' },
  plugins: [generator()],
});
