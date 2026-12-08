import { RolldownMagicString } from 'rolldown';
import { apply, defineConfig, definePlugin } from '../../src/index.ts';

const templates = definePlugin({
  name: 'resource-templates',
  setup(api) {
    api.file({
      include: '**/*.json.ts',
      async transform(file, ctx) {
        const value = await ctx.evaluate(file);
        return [
          { pack: 'resources', path: file.path.replace(/\.ts$/, ''), kind: 'json', value },
          { pack: ctx.pack.id, id: 'virtual:template', kind: 'module', code: 'export default ' + JSON.stringify(value) },
        ];
      },
    });
  },
});

const runtime = definePlugin({
  name: 'runtime-label',
  setup(api) {
    api.rolldown({
      name: 'runtime-label',
      transform: {
        filter: { id: /\/scripts\/main\.ts$/ },
        handler(code, id) {
          const transformed = new RolldownMagicString(code);
          transformed.replace('"__PROFILE_LABEL__"', '"compiled by the runtime hook"');
          return {
            code: transformed.toString(),
            map: transformed.generateMap({ source: id, includeContent: true }),
          };
        },
      },
    });
  },
});

export default defineConfig({
  packs: ['packs/*'],
  outDir: 'dist',
  plugins: [
    apply(templates, { packs: ['gameplay'], include: 'data/**' }),
    apply(runtime, { packs: ['gameplay'] }),
  ],
  profiles: {
    release: { scripts: { minify: true } },
    trace: { scripts: { sourcemap: true } },
  },
});
