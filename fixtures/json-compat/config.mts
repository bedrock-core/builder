import { defineConfig } from '@bedrock-core/builder';

const packs = { resources: { input: 'packs/resources', output: 'dist/resources' } };

defineConfig({
  profiles: {
    default: { packs },
    alternate: { packs: { resources: { ...packs.resources, manifest: 'manifest.test.jsonc' } } },
  },
});
