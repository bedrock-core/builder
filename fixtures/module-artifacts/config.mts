export default {
  packs: ['packs/*'],
  plugins: [{ module: './rules.mts', packs: ['gameplay'] }],
  profiles: { test: { manifestPath: 'packs/gameplay/manifest.test.json' } },
};
