import { join } from 'node:path';
import { defineConfig } from '@bedrock-core/builder';

const development = process.env.APPDATA && join(process.env.APPDATA, 'Minecraft Bedrock/Users/Shared/games/com.mojang');

defineConfig({
  profiles: {
    default: {
      pretty: { indent: 'tab' },
      packs: {
        resourcePack: {
          input: 'packs/RP',
          output: development
            ? join(development, 'development_resource_packs', '{{PROJECT_NAME}}')
            : 'build/{{PROJECT_NAME}}_rp',
        },
      },
    },
    build: {
      packs: {
        resourcePack: {
          input: 'packs/RP',
          output: 'build/{{PROJECT_NAME}}_rp',
        },
      },
    },
    'build-optimized': {
      packs: {
        resourcePack: {
          input: 'packs/RP',
          output: 'build/production/{{PROJECT_NAME}}_rp',
        },
      },
    },
  },
});
