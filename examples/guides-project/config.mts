import { defineConfig } from '@bedrock-core/builder';
import { i18n } from '@bedrock-core/i18n/builder';
import { guides } from '@bedrock-core/guides/builder';
import { ui } from '@bedrock-core/ui-compiler';

const plugins = [i18n(), guides(), ui()];

defineConfig({
  profiles: {
    default: {
      plugins,
      packs: {
        logic: { input: './packs/BP', output: './dist/BP', scripts: { tsconfig: 'tsconfig.json' } },
        assets: { input: './packs/RP', output: './dist/RP', scripts: { tsconfig: 'tsconfig.json' } },
      },
    },
  },
});
