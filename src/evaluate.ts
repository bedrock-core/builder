import { BuildCache } from './cache.ts';
import { Compiler } from './compiler.ts';
import type { FileContext } from './index.ts';
import { ModuleTransforms } from './module-transforms.ts';
import type { Pack } from './native.ts';

export { javascript } from './compiler.ts';
export { parseJson } from './json.ts';

/** Evaluate trusted modules outside a pack build using Builder's compiler and resolvers. */
export function createModuleEvaluator(root: string, dependencyRoot = root): FileContext['evaluateModule'] {
  const cache = new BuildCache(root, false, () => undefined, () => {});
  const pack: Pack = {
    id: 'standalone', kind: 'resource', moduleTypes: [], root, uuid: '', manifest: {}, files: [], displayKeys: [],
    externals: [], entries: [], dependencies: [],
  };
  const compiler = new Compiler(dependencyRoot, [pack], new Map(), [], new Map(), new Map(), cache,
    new ModuleTransforms(root, 'default', undefined, [], cache));

  return (file, options) => compiler.evaluateModule(pack, file, options);
}
