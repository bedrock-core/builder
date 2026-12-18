import { readFile } from 'node:fs/promises';
import { defineConfig, definePlugin } from '@bedrock-core/builder';
import { generator } from '@bedrock-core/builder-generator';
import { label } from './shared/config.ts';

const input = definePlugin({
  name: 'input',
  buildPack: {
    filter: { id: 'data/input.txt' },
    cache: 'input-v1',
    artifacts: { produces: ['input'] },
    async handler() {
      const context = this;
      const [file] = this.files;
      this.consume([file.absolutePath]);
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
  },
});

const hostInput = definePlugin({
  name: 'host-input',
  buildPack: {
    filter: { id: 'data/host.ts' },
    async handler() {
      const context = this;
      const [file] = this.files;
      this.consume([file.absolutePath]);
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
  },
});

defineConfig({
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
