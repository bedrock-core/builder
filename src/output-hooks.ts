import { readFile } from 'node:fs/promises';
import { ordered } from './hooks.ts';
import type { Lifecycle } from './lifecycle.ts';
import type { GeneratedFile, SourceCopy } from './native.ts';
import type { GeneratePackContext } from './index.ts';

export async function generatePacks(lifecycle: Lifecycle, copies: SourceCopy[], generated: Map<string, GeneratedFile>,
  outputPath: (path: string) => string, exclude: (path: string) => void) {
  if (!lifecycle.generators.length) {
    return;
  }

  const sources = new Map(copies.map(file => [file.outputPath.toLowerCase(), file]));
  const claims = new Set<string>();

  for (const { pack, run } of ordered(lifecycle.generators)) {
    const prefix = pack.id + '/';
    const key = (path: string) => (prefix + outputPath(path)).toLowerCase();

    const update = (path: string, operation: 'emit' | 'replace' | 'remove', content?: string | Uint8Array) => {
      const id = key(path);
      const current = generated.get(id) ?? sources.get(id);

      if (path.toLowerCase() === 'manifest.json' || claims.has(id)
        || (operation === 'emit' ? current !== undefined : current === undefined)) {
        throw new Error('Invalid or overlapping generatePack ' + operation + ': ' + prefix + path);
      }

      claims.add(id);
      sources.delete(id);

      if (operation === 'remove') {
        generated.delete(id);
        exclude(id);
      } else {
        generated.set(id, { ...generated.get(id), outputPath: current?.outputPath ?? prefix + path, contents: Buffer.from(content!) });
      }
    };

    const context: GeneratePackContext = {
      pack,
      get files() {
        return [...sources.values(), ...generated.values()].filter(file => file.outputPath.startsWith(prefix))
          .map(file => file.outputPath.slice(prefix.length)).sort();
      },
      async read(path) {
        const id = key(path);
        const file = generated.get(id) ?? sources.get(id);

        if (!file) {
          throw new Error('Unknown pack output: ' + prefix + path);
        }

        return 'contents' in file ? Buffer.from(file.contents) : readFile(file.sourcePath);
      },
      emit: (path, content) => update(path, 'emit', content),
      replace: (path, content) => update(path, 'replace', content),
      remove: path => update(path, 'remove'),
    };

    await run(context);
  }

  copies.length = 0;

  for (const source of sources.values()) {
    copies.push(source);
  }
}
