import { join, relative } from 'node:path';
import { sourceKey } from './compiler.ts';
import type { ResolvedConfig } from './config.ts';
import type { ObserveFiles } from './cache.ts';
import { manifestModule, selectManifestName } from './manifest/paths.ts';
import { native } from './native.ts';
import type { Pack, PackInventory } from './native.ts';
import { resolveProjectManifests } from './manifest/index.ts';
import { readManifestSources } from './manifest/sources.ts';

export async function resolvePacks(config: ResolvedConfig, observe?: ObserveFiles) {
  const serialized = native.discover(config.root, config.packs.map(({ id, input }) => ({ id, input })));
  const inventories = JSON.parse(serialized) as PackInventory[];
  const selected = new Map(config.packs.map(({ id, manifest }) => [id, manifest]));

  const inputs = new Set([config.path]);

  const track = (file: string) => {
    inputs.add(file);
  };

  const sourcesToRead = inventories.map((pack) => {
    const base = selectManifestName(pack.files.map(file => file.path), pack.id, true);

    return {
      file: join(pack.root, selected.get(pack.id) ?? base ?? 'manifest.json'),
      tsconfig: config.packScripts.get(pack.id)?.tsconfig,
    };
  });
  const authored = await readManifestSources(sourcesToRead, { root: config.root }, observe);
  const manifestSources = new Set(sourcesToRead.map(({ file }) => sourceKey(file)));

  for (const { inputs: dependencies, sources } of authored) {
    dependencies.forEach(track);

    for (const file of [...sources, ...dependencies.filter(file => manifestModule.test(file))]) {
      manifestSources.add(sourceKey(file));
    }
  }

  const sources = inventories.map((pack, index) => [pack.id, authored[index].manifest] as const);
  const manifests = resolveProjectManifests(Object.fromEntries(sources), {
    dependencyRoot: config.root,
    registerDependency: track,
  });
  const packs = JSON.parse(native.resolvePacks(serialized, JSON.stringify(manifests))) as Omit<Pack, 'moduleTypes'>[];
  const namespaces = new Map(packs.map(pack => [pack.id, manifests[pack.id].namespace]));
  const resolved = packs.map((pack) => {
    const inherited = new Set(packs.filter(owner => owner.kind === 'behavior' && owner.dependencies.includes(pack.id))
      .map(owner => namespaces.get(owner.id)).filter((namespace): namespace is string => typeof namespace === 'string'));
    const namespace = namespaces.get(pack.id) ?? (pack.kind === 'resource' && inherited.size === 1 ? [...inherited][0] : undefined);
    const header = (pack.manifest as { header: Record<string, unknown> }).header;
    const displayKeys = (['pack.name', 'pack.description'] as const).filter(key => Object.values(header).includes(key));
    const metadata = (pack.manifest as { metadata?: { authors?: string[] } }).metadata;
    const display = {
      name: typeof header.name === 'string' ? header.name : undefined,
      description: typeof header.description === 'string' ? header.description : undefined,
      authors: metadata?.authors,
    };
    const { modules } = pack.manifest as { modules: { type: string }[] };
    const moduleTypes = [...new Set(modules.map(module => module.type))];

    return { ...pack, moduleTypes, namespace: typeof namespace === 'string' ? namespace : undefined, displayKeys, display };
  });

  return { packs: resolved, manifestSources, manifestInputs: [...inputs].sort() };
}

export function packRelative(root: string, file: string): string {
  return relative(root, file).split('\\').join('/');
}
