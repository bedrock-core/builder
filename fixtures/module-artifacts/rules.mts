import { join } from 'node:path';
import { definePlugin, isBehaviorPack } from '@bedrock-core/builder';

export default definePlugin({
  name: 'module-fixture',
  when: isBehaviorPack,
  setup(api) {
    api.module({
      include: 'scripts/*.ts',
      cache: 'runtime-v1',
      async transform(code, file, context) {
        if (file.path === 'scripts/shared.ts') {
          const { label } = await context.readJson('../resources/texts/label.json') as { label: string };
          context.emit({ kind: 'json', pack: 'resources', path: 'generated/runtime.json', value: { label } });
          context.emit({ kind: 'binary', pack: 'resources', path: 'generated/runtime.bin', content: new Uint8Array([0, 7, 255]) });
          return code.replace('"__GENERATED_LABEL__"', JSON.stringify(label));
        }
        if (code.includes('DUPLICATE_MODULE_ARTIFACT')) {
          context.emit({ kind: 'json', pack: 'resources', path: 'generated/runtime.json', value: { duplicate: true } });
        }
        return null;
      },
    });

    api.module({
      target: 'build-time',
      include: 'templates/*.ts',
      cache: 'template-module-v1',
      transform(code, _file, context) {
        if (code.includes('TEMPLATE_ERROR')) {
          throw new Error('Fixture module transform failed');
        }
        context.emit({ kind: 'json', pack: context.pack.id, path: 'generated/template-module.json', value: { compiled: true } });
        return code.replace('"__TEMPLATE__"', '"evaluated"');
      },
    });

    api.file({
      include: 'templates/*.ts',
      cache: 'template-file-v1',
      async transform(file, context) {
        const input = {
          path: 'data/source.json',
          absolutePath: join(context.pack.root, 'data/source.json'),
        };
        return [{
          kind: 'json', pack: context.pack.id, path: 'generated/template.json',
          value: { result: await context.evaluate(file), settings: await context.readJson(input) },
        }];
      },
    });
  },
});

