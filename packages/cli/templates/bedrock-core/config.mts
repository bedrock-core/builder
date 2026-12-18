import { join } from 'node:path';
import { defineConfig } from '@bedrock-core/builder';
import { generator } from '@bedrock-core/builder-generator';
import { config } from '@bedrock-core/config/builder';
import { guides } from '@bedrock-core/guides/builder';
import { i18n } from '@bedrock-core/i18n/builder';
import { server } from '@bedrock-core/server/plugin';
import { ui } from '@bedrock-core/ui-compiler';

const plugins = [generator(), server(), i18n(), config(), guides(), ui()];
const development = process.env.APPDATA && join(process.env.APPDATA, 'Minecraft Bedrock/Users/Shared/games/com.mojang');

defineConfig({
  profiles: {
    default: {
      plugins,
      pretty: { indent: 'tab' },
      packs: {
        behaviorPack: {
          input: 'packs/BP',
          output: development
            ? join(development, 'development_behavior_packs', '{{PROJECT_NAME}}')
            : 'build/{{PROJECT_NAME}}_bp',
          scripts: { sourcemap: true },
        },
        resourcePack: {
          input: 'packs/RP',
          output: development
            ? join(development, 'development_resource_packs', '{{PROJECT_NAME}}')
            : 'build/{{PROJECT_NAME}}_rp',
        },
      },
    },
    build: {
      plugins,
      packs: {
        behaviorPack: {
          input: 'packs/BP',
          output: 'build/{{PROJECT_NAME}}_bp',
        },
        resourcePack: {
          input: 'packs/RP',
          output: 'build/{{PROJECT_NAME}}_rp',
        },
      },
    },
    'build-optimized': {
      plugins,
      packs: {
        behaviorPack: {
          input: 'packs/BP',
          output: 'build/production/{{PROJECT_NAME}}_bp',
        },
        resourcePack: {
          input: 'packs/RP',
          output: 'build/production/{{PROJECT_NAME}}_rp',
        },
      },
    },
    test: {
      plugins,
      pretty: { indent: 'tab' },
      packs: {
        behaviorPack: {
          input: 'packs/BP',
          output: development
            ? join(development, 'development_behavior_packs', '{{PROJECT_NAME}}')
            : 'build/test/BP',
          manifest: 'manifest.test.json',
          scripts: { tsconfig: 'tsconfig.test.json', sourcemap: true },
        },
        resourcePack: {
          input: 'packs/RP',
          output: development
            ? join(development, 'development_resource_packs', '{{PROJECT_NAME}}')
            : 'build/test/RP',
          scripts: { tsconfig: 'tsconfig.test.json' },
        },
      },
    },
    'build-test': {
      plugins,
      packs: {
        behaviorPack: {
          input: 'packs/BP',
          output: 'build/test/BP',
          manifest: 'manifest.test.json',
          scripts: { tsconfig: 'tsconfig.test.json' },
        },
        resourcePack: {
          input: 'packs/RP',
          output: 'build/test/RP',
          scripts: { tsconfig: 'tsconfig.test.json' },
        },
      },
    },
  },
});
