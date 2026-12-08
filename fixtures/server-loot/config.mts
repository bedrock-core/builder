import { defineConfig } from '../../src/index.ts';
import { generator } from '@bedrock-core/builder-generator';
import { server } from '@bedrock-core/server-plugin';

export default defineConfig({
  packs: { ranger: 'packs/Ranger', workshop: 'packs/Workshop', outpost: 'packs/Outpost' },
  plugins: [server(), generator()],
});
