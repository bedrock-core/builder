const base = {
  packs: {
    gameplay: { input: 'packs/gameplay', output: 'dist/gameplay' },
    resources: { input: 'packs/resources', output: 'dist/resources' },
  },
  plugins: [{ module: './rules.mts' }],
};

export default {
  profiles: {
    default: base,
    test: { ...base, packs: { ...base.packs, gameplay: { ...base.packs.gameplay, manifest: 'manifest.test.json' } } },
  },
};
