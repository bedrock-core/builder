import { defineConfig } from '../../src/index.ts';
import { ui } from '@bedrock-core/ui-compiler';

export default defineConfig({
  profiles: {
    default: {
      packs: {
        gameplay: { input: 'packs/gameplay', output: 'dist/gameplay' },
        resources: { input: 'packs/resources', output: 'dist/resources', scripts: { tsconfig: 'tsconfig.json' } },
      },
      plugins: [ui()],
    },
  },
});
