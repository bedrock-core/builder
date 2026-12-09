const packs = { resources: { input: 'packs/resources', output: 'dist/resources' } };

export default {
  profiles: {
    default: { packs },
    alternate: { packs: { resources: { ...packs.resources, manifest: 'manifest.test.jsonc' } } },
  },
};
