import { readFile } from 'node:fs/promises';
import { defineConfig, definePlugin } from '../../src/index.ts';
import { generator } from '@bedrock-core/builder-generator';
import { label } from './shared/config.ts';

const input = definePlugin({
  name: 'input',
  setup(api) {
    api.file({
      include: 'data/input.txt',
      cache: 'input-v1',
      schedule: { produces: ['input'], parallel: true },
      async transform(file, context) {
        const value = (await context.readText(file)).trim();
        if (value === 'interim') {
          console.error('incremental fixture read interim input');
          await new Promise(resolve => setTimeout(resolve, 750));
        }
        if (value === 'error') {
          throw new Error('Invalid incremental fixture input');
        }
        return [{ kind: 'intermediate', id: 'input', value: value === 'configured' ? label : value }];
      },
    });
  },
});

const hostInput = definePlugin({
  name: 'host-input',
  setup(api) {
    api.file({
      include: 'data/host.ts',
      async transform(file, context) {
        const value = await context.evaluate(file);
        const external = process.env.BEDROCK_BUILDER_FIXTURE_EXTERNAL;
        let extra: string | null = null;
        if (external) {
          await context.watchFile(external);
          try {
            extra = await readFile(external, 'utf8');
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
              throw error;
            }
          }
        }
        return [{
          kind: 'json', pack: context.pack.id, path: 'data/host.json',
          value: { label, value, extra },
        }];
      },
    });
  },
});

export default defineConfig({
  profiles: {
    default: {
      packs: {
        gameplay: {
          input: 'packs/gameplay',
          output: 'output/packs/gameplay',
          scripts: { generatedImports: { '@fixture/generated': 'generator:gameplay:data/value.json' } },
        },
      },
      plugins: [
        input,
        generator({
          include: 'packs/*/data/*.ts',
          exclude: 'packs/*/data/host.ts',
          cache: true,
          generatedImports: { '@fixture/input': 'input' },
        }),
        hostInput,
      ],
    },
  },
});
