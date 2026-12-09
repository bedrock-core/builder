import { readFile, realpath } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';
import { BuildCache } from '../cache.ts';
import type { ObserveFiles } from '../cache.ts';
import { Compiler, sourceKey } from '../compiler.ts';
import { ModuleTransforms } from '../module-transforms.ts';
import { native, type ManifestDocument, type Pack } from '../native.ts';
import type { JsonObject, ManifestResolveOptions, ResolvedManifest } from './index.ts';
import { manifestModule } from './paths.ts';

function object(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function mergeObjects(parent: JsonObject, child: JsonObject): JsonObject {
  return Object.fromEntries([...new Set([...Object.keys(parent), ...Object.keys(child)])].map((key) => {
    const previous = parent[key];
    const next = child[key];

    if (!Object.hasOwn(child, key)) {
      return [key, structuredClone(previous)];
    }

    return [key, Object.hasOwn(parent, key) && object(previous) && object(next)
      ? mergeObjects(previous, next)
      : structuredClone(next)];
  }));
}

export async function readManifestSources(files: readonly { file: string; tsconfig?: string }[], options: ManifestResolveOptions,
  observe?: ObserveFiles): Promise<ResolvedManifest[]> {
  const { signal } = options;

  signal?.throwIfAborted();
  const root = options.root === undefined ? undefined : resolve(options.root);
  const boundary = root && await realpath(root);
  const compilers = new Map<string, { compiler: Compiler; pack: Pack }>();
  const documents = new Map<string, Promise<{ document: ManifestDocument; inputs: readonly string[] }>>();

  async function load(file: string, tsconfig?: string) {
    if (!manifestModule.test(file)) {
      return { document: native.parseManifestDocument(file, await readFile(file, { signal })), inputs: [] };
    }

    const project = boundary ?? dirname(file);
    let environment = compilers.get(project);

    if (!environment) {
      const pack: Pack = {
        root: project, id: 'manifest', kind: 'resource', moduleTypes: [], uuid: '', manifest: {}, files: [],
        displayKeys: [], dependencies: [], externals: [], entries: [],
      };
      const cache = new BuildCache(project, false, () => undefined, observe ?? (() => {}));
      const compiler = new Compiler(project, [pack], new Map(), [], new Map(), new Map(), cache,
        new ModuleTransforms(project, 'default', undefined, [], cache));

      environment = { pack, compiler };
      compilers.set(project, environment);
    }

    const { compiler, pack } = environment;
    const { value, inputs } = await compiler.evaluateModule(pack, { path: relative(project, file), absolutePath: file },
      { tsconfig });
    const exported: unknown = await value;
    const output: unknown = typeof exported === 'function' ? await exported() : exported;

    if (!object(output)) {
      throw new Error(file + ' must default-export a manifest object');
    }

    const serialized = JSON.stringify(output);

    if (!serialized?.startsWith('{')) {
      throw new Error(file + ' must default-export a serializable manifest object');
    }

    return { document: native.parseManifestDocument(file, Buffer.from(serialized)), inputs };
  }

  return Promise.all(files.map(async ({ file, tsconfig }) => {
    const chain = new native.ManifestChain(file, root, boundary);
    const inputs = new Set<string>();

    for (let requested = chain.requested; requested != null; requested = chain.requested) {
      signal?.throwIfAborted();
      observe?.([requested]);
      const physical = chain.open();
      // Configurations can resolve different imports in the same inherited module.
      const compilerConfig = manifestModule.test(physical) && tsconfig
        ? resolve(boundary ?? dirname(physical), tsconfig)
        : undefined;
      const key = JSON.stringify([sourceKey(physical), compilerConfig && sourceKey(compilerConfig)]);

      inputs.add(physical);
      let loaded = documents.get(key);

      if (!loaded) {
        loaded = load(physical, compilerConfig);
        documents.set(key, loaded);
      }

      const { document, inputs: dependencies } = await loaded;

      signal?.throwIfAborted();
      dependencies.forEach(dependency => inputs.add(dependency));
      chain.append(document);
    }

    const { manifest, inputs: sources } = JSON.parse(chain.finish()) as Pick<ResolvedManifest, 'manifest' | 'inputs'>;

    return { manifest, inputs: [...inputs], sources };
  }));
}
