import { defineConfig, definePlugin } from '@bedrock-core/builder';
import { generator } from '@bedrock-core/builder-generator';

const sideStarted = Promise.withResolvers<void>();

const input = definePlugin({
  name: 'input',
  buildPack: {
    filter: { id: 'data/input.txt' },
    artifacts: { produces: ['input'] },
    async handler() {
      const context = this;
      const [file] = this.files;
      this.consume([file.absolutePath]);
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
  },
});

const side = definePlugin({
  name: 'side',
  buildPack: {
    filter: { id: 'data/side.txt' },
    artifacts: { produces: ['side'] },
    async handler() {
      const context = this;
      const [file] = this.files;
      this.consume([file.absolutePath]);
      sideStarted.resolve();
      const value = await context.readText(file);
      return [{ kind: 'intermediate', id: 'side', value }];
    },
  },
});

const summary = definePlugin({
  name: 'summary',
  buildPack: {
    filter: { id: 'data/summary.txt' },
    artifacts: { requires: ['input', 'side'] },
    async handler() {
      const context = this;
      const [file] = this.files;
      this.consume([file.absolutePath]);
      const label = (await context.readText(file)).trim();
      return [{
        kind: 'json', pack: context.pack.id, path: 'data/summary.json',
        value: { label, input: context.readArtifact('input'), side: context.readArtifact('side') },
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
          output: 'dist/gameplay',
          scripts: { generatedImports: { '@bedrock-core/generated/settings': 'generator:gameplay:data/settings.json' } },
        },
        resources: { input: 'packs/resources', output: 'dist/resources' },
      },
      concurrency: 2,
      plugins: [
        input,
        side,
        generator({ generatedImports: { '@bedrock-core/generated/input': 'input' } }),
        summary,
      ],
    },
  },
});
