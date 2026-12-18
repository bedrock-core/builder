const packs = {
  gameplay: { input: 'packs/gameplay', output: 'dist/gameplay' },
  resources: { input: 'packs/resources', output: 'dist/resources' },
};

export const project = {
  profiles: {
    default: { packs },
    test: { packs: { ...packs, gameplay: { ...packs.gameplay, manifest: 'manifest.test.json' } } },
    preview: { packs: { ...packs, gameplay: { ...packs.gameplay, manifest: 'manifest.preview.ts' } } },
  },
};
