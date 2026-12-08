import { defineConfig } from '../../src/index.ts';
import { i18n } from '@bedrock-core/i18n/builder';

export default defineConfig({
  packs: { resources: 'packs/resources' },
  plugins: [i18n()],
});
