import { realpath } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { sourceKey } from './compiler.ts';
import type { ResolvedConfig } from './config.ts';
import type { ObserveFiles } from './cache.ts';
import { manifestModule, selectManifestName } from './manifest/paths.ts';
import { native } from './native.ts';
import type { Pack, PackInventory } from './native.ts';
import { resolveManifestSources, resolveProjectManifests } from './manifest/index.ts';

export async function resolvePacks(config: ResolvedConfig, observe?: ObserveFiles) {
  const serialized = native.discover(config.root, config.packs);
  const inventories = JSON.parse(serialized) as PackInventory[];
  const byRoot = new Map(inventories.map(pack => [sourceKey(pack.root), pack]));
  const selected = new Map<string, string>();

  for (const entry of config.manifestPaths) {
    const file = resolve(config.root, entry);
    const parent = await realpath(dirname(file));
    const pack = byRoot.get(sourceKey(parent));

    if (!pack) {
      throw new Error('Manifest source must be at a configured pack root: ' + entry);
    }

    if (selected.has(pack.id)) {
      throw new Error('Two manifestPath entries select the same pack: ' + pack.id);
    }

    selected.set(pack.id, file);
  }

  const inputs = new Set([config.path]);

  const track = (file: string) => {
    inputs.add(file);
  };

  const sourcePaths = inventories.map((pack) => {
    const base = selectManifestName(pack.files.map(file => file.path), pack.id, true);

    return selected.get(pack.id) ?? join(pack.root, base ?? 'manifest.json');
  });
  const authored = await resolveManifestSources(sourcePaths, { root: config.root, validate: false, tsconfig: config.scripts.tsconfig }, observe);
  const manifestSources = new Set(sourcePaths.map(sourceKey));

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
