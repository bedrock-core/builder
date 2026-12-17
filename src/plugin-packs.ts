import type { ResolvedConfig } from './config.ts';
import type { PackInfo } from './index.ts';
import { eligible, fileSelector } from './hooks.ts';
import { native } from './native.ts';

export function withLinkedPacks(owners: readonly PackInfo[], packs: readonly PackInfo[]) {
  const ids = new Set(owners.flatMap(pack => [pack.id, ...pack.dependencies]));
  const ownerIds = new Set(owners.map(pack => pack.id));

  return packs.filter(pack => ids.has(pack.id) || pack.dependencies.some(id => ownerIds.has(id)));
}

export function selectPlugins(config: ResolvedConfig, packs: readonly PackInfo[]) {
  const applications = config.plugins.map((plugin, index) => {
    const select = fileSelector(plugin.filter, plugin.name);
    const owners = packs.filter(pack => (plugin.filter?.id === undefined || select(pack.files).length > 0)
      && eligible(pack, plugin, plugin.name));

    return { index, plugin, owners };
  });

  native.validatePlugins(config.profile, applications.map(({ plugin, owners }) => ({
    name: plugin.name, packs: owners.map(pack => pack.id), ...plugin.requires,
  })));

  return applications.filter(application => application.owners.length > 0);
}
