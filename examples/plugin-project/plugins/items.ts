import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { definePlugin } from '@bedrock-core/builder';

export default definePlugin({
  name: 'items',
  configResolved(api) {
    const source = join(api.root, 'items.json');

    api.observe([source]);

    return {
      async finalize(context) {
        const data = JSON.parse(await readFile(source, 'utf8'));

        context.emit({ kind: 'json', pack: context.pack.id, path: 'generated-items.json',
          value: data });
      },
    };
  },
});
