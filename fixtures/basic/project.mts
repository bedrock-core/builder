import { RolldownMagicString } from 'rolldown';
import { definePlugin } from '@bedrock-core/builder';

const templates = definePlugin({
  name: 'resource-templates',
  filter: { kind: 'behavior' },
  buildPack: {
    filter: { id: 'data/**/*.json.ts' },
    async handler() {
      const ctx = this;
      const [file] = this.files;
      this.consume([file.absolutePath]);
      const value = await ctx.evaluate(file);
      return [
        { pack: 'resources', path: file.path.replace(/\.ts$/, ''), kind: 'json', value },
        { pack: ctx.pack.id, id: 'virtual:template', kind: 'module', code: 'export default ' + JSON.stringify(value) },
      ];
    },
  },
});

const runtime = definePlugin({
  name: 'runtime-label',
  filter: { kind: 'behavior' },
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

const base = {
  packs: {
    gameplay: { input: 'packs/gameplay', output: 'dist/gameplay' },
    resources: { input: 'packs/resources', output: 'dist/resources' },
  },
  plugins: [templates, runtime],
};

export const project = {
  profiles: {
    default: base,
    deploy: {
      ...base,
      packs: {
        gameplay: { ...base.packs.gameplay, output: 'build/behavior/gameplay' },
        resources: { ...base.packs.resources, output: 'build/resources/resources' },
      },
    },
    release: {
      ...base,
      packs: { ...base.packs, gameplay: { ...base.packs.gameplay, scripts: { minify: true } } },
    },
    trace: {
      ...base,
      packs: { ...base.packs, gameplay: { ...base.packs.gameplay, scripts: { sourcemap: true } } },
    },
  },
};
