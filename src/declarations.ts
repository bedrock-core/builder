import { resolve } from 'node:path';
import type { InputTrace } from './cache.ts';
import { extensions, sourceKey } from './compiler.ts';
import type { ResolvedConfig } from './config.ts';
import type { FindCallsOptions, ImportedCall } from './index.ts';
import { jsonOutputPath } from './json.ts';
import { native, type DeclarationIndex, type Pack } from './native.ts';
import { packRelative } from './pack-manifests.ts';

export function declarations(config: ResolvedConfig, packs: ReadonlyMap<string, Pack>, transformed: ReadonlyMap<string, string>, overlay: ReadonlyMap<string, string>) {
  const indexes = new Map<string, Promise<{ index: DeclarationIndex; inputs: ReturnType<DeclarationIndex['inputs']> }>>();

  function key(id: string) {
    const pack = packs.get(id);

    return pack && [pack.root, pack.entries, pack.dependencies, config.packScripts.get(id)?.tsconfig];
  }

  async function find(current: Pack, { from, imported, pack = current }: FindCallsOptions, trace: InputTrace): Promise<readonly ImportedCall[]> {
    const owner = packs.get(pack.id);

    if (!owner || (current !== owner && !current.dependencies.includes(owner.id) && !owner.dependencies.includes(current.id))) {
      throw new Error('findCalls requires the current pack or a directly linked pack: ' + pack.id);
    }

    if (typeof from !== 'string' || !from || typeof imported !== 'string' || !imported) {
      throw new Error('findCalls requires a module specifier and an imported name');
    }

    trace.value('discovery', owner.id, key(owner.id));

    if (!owner.entries.length) {
      return [];
    }

    let pending = indexes.get(owner.id);

    if (!pending) {
      const tsconfig = config.packScripts.get(owner.id)?.tsconfig;

      pending = native.indexDeclarations({
        root: config.root,
        packRoot: owner.root,
        entries: owner.entries.map(entry => resolve(owner.root, entry.source)),
        tsconfig: tsconfig ? resolve(config.root, tsconfig) : undefined,
        extensions,
        transformed: Object.fromEntries([...transformed].filter(([path]) => /\.(?:[cm]?[jt]sx?|json[5c]?)$/i.test(path))),
      }).then(index => ({ index, inputs: index.inputs() }));
      indexes.set(owner.id, pending);
    }

    const { index, inputs } = await pending;

    // A cached empty result depends on the same graph as a successful lookup.
    await Promise.all([
      ...inputs.files.map((file) => {
        const path = sourceKey(jsonOutputPath(file));

        trace.value('overlay', path, overlay.get(path));

        return trace.file(file, inputs.snapshots[file]);
      }),
      ...inputs.missing.map(file => trace.path(file)),
      ...inputs.configs.map(file => trace.tsconfig(file)),
    ]);

    return index.find(from, imported).map(({ id, file, line, column, argumentCount }) => ({
      file: { path: packRelative(owner.root, file), absolutePath: file },
      line, column, argumentCount,
      async evaluateArgument(argument: number) {
        if (!Number.isSafeInteger(argument) || argument < 0 || argument > 0xffff_ffff) {
          throw new RangeError('Expected a non-negative argument index');
        }

        return JSON.parse(index.evaluate(id, argument));
      },
    }));
  }

  return { key, find };
}
