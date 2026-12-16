import { defineConfig } from '@bedrock-core/builder';
import { generator } from '@bedrock-core/builder-generator';
import { i18n } from '@bedrock-core/i18n/builder';
import { guides } from '@bedrock-core/guides/builder';
import { ui } from '@bedrock-core/ui-compiler';

const plugins = [generator(), i18n(), guides(), ui()];

defineConfig({
  profiles: {
    default: {
      plugins,
      packs: {
        logic: { input: './packs/BP', output: './dist/BP' },
        assets: { input: './packs/RP', output: './dist/RP' },
        theme: { input: './packs/theme', output: './dist/theme' },
      },
    },
    test: {
      plugins,
      packs: {
        logic: { input: './packs/BP', output: './dist/test/BP', manifest: 'manifest.test.json' },
        assets: { input: './packs/RP', output: './dist/test/RP' },
        theme: { input: './packs/theme', output: './dist/test/theme' },
      },
    },
  },
});
