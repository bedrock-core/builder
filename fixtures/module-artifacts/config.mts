import { defineConfig } from '@bedrock-core/builder';
import rules from './rules.mts';

const base = {
  packs: {
    gameplay: { input: 'packs/gameplay', output: 'dist/gameplay' },
    resources: { input: 'packs/resources', output: 'dist/resources' },
  },
  plugins: [rules],
};

defineConfig({
  profiles: {
    default: base,
    test: { ...base, packs: { ...base.packs, gameplay: { ...base.packs.gameplay, manifest: 'manifest.test.json' } } },
  },
});
