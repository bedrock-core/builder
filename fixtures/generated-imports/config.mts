import { defineConfig, definePlugin } from '../../src/index.ts';
import { generator } from '@bedrock-core/builder-generator';

const sideStarted = Promise.withResolvers<void>();

const input = definePlugin({
  name: 'input',
  setup(api) {
    api.file({
      include: 'data/input.txt',
      schedule: { produces: ['input'], parallel: true },
      async transform(file, context) {
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            sideStarted.promise,
            new Promise<never>((_, reject) => {
              timeout = setTimeout(() => reject(new Error('Independent file jobs did not overlap')), 5_000);
            }),
          ]);
        } finally {
          clearTimeout(timeout);
        }
        const value = JSON.parse(await context.readText(file));
        return [{ kind: 'intermediate', id: 'input', value }];
      },
    });
  },
});

const side = definePlugin({
  name: 'side',
  setup(api) {
    api.file({
      include: 'data/side.txt',
      schedule: { produces: ['side'], parallel: true },
      async transform(file, context) {
        sideStarted.resolve();
        const value = await context.readText(file);
        return [{ kind: 'intermediate', id: 'side', value }];
      },
    });
  },
});

const summary = definePlugin({
  name: 'summary',
  setup(api) {
    api.file({
      include: 'data/summary.txt',
      schedule: { requires: ['input', 'side'], parallel: true },
      async transform(file, context) {
        const label = (await context.readText(file)).trim();
        return [{
          kind: 'json', pack: context.pack.id, path: 'data/summary.json',
          value: { label, input: context.readArtifact('input'), side: context.readArtifact('side') },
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
          output: 'dist/gameplay',
          scripts: { generatedImports: { '@bedrock-core/generated/settings': 'generator:gameplay:data/settings.json' } },
        },
      },
      concurrency: 2,
      plugins: [
        generator({ generatedImports: { '@bedrock-core/generated/input': 'input' } }),
        input,
        side,
        summary,
      ],
    },
  },
});
