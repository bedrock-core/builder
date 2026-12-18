import { join } from 'node:path';
import { defineConfig } from '@bedrock-core/builder';

const development = process.env.APPDATA && join(process.env.APPDATA, 'Minecraft Bedrock/Users/Shared/games/com.mojang');

defineConfig({
  profiles: {
    default: {
      pretty: { indent: 'tab' },
      packs: {
        behaviorPack: {
          input: 'packs/BP',
          output: development
            ? join(development, 'development_behavior_packs', '{{PROJECT_NAME}}')
            : 'build/{{PROJECT_NAME}}_bp',
          scripts: { sourcemap: true },
        },
      },
    },
    build: {
      packs: {
        behaviorPack: {
          input: 'packs/BP',
          output: 'build/{{PROJECT_NAME}}_bp',
        },
      },
    },
    'build-optimized': {
      packs: {
        behaviorPack: {
          input: 'packs/BP',
          output: 'build/production/{{PROJECT_NAME}}_bp',
        },
      },
    },
    test: {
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
      },
    },
    'build-test': {
      packs: {
        behaviorPack: {
          input: 'packs/BP',
          output: 'build/test/BP',
          manifest: 'manifest.test.json',
          scripts: { tsconfig: 'tsconfig.test.json' },
        },
      },
    },
  },
});
