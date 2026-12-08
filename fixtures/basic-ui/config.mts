import { defineConfig } from '../../src/index.ts';
import { ui } from '@bedrock-core/ui-compiler';

export default defineConfig({
  packs: { gameplay: 'packs/gameplay', resources: 'packs/resources' },
  plugins: [ui()],
  scripts: { tsconfig: 'tsconfig.json' },
});
