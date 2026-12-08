import { defineConfig } from '../../src/index.ts';
import { ui } from '@bedrock-core/ui-compiler';

export default defineConfig({
  packs: { shop: 'packs/shop/BP', shop_ui: 'packs/shop/RP', lodge: 'packs/lodge/BP', lodge_ui: 'packs/lodge/RP' },
  plugins: [ui()],
  scripts: { tsconfig: 'tsconfig.json' },
});
