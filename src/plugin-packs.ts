import type { ResolvedConfig } from './config.ts';
import type { PackInfo } from './index.ts';
import type { HookRegistry } from './hooks.ts';
import { native } from './native.ts';

export function withLinkedPacks(owners: readonly PackInfo[], packs: readonly PackInfo[]) {
  const ids = new Set(owners.flatMap(pack => [pack.id, ...pack.dependencies]));
  const ownerIds = new Set(owners.map(pack => pack.id));

  return packs.filter(pack => ids.has(pack.id) || pack.dependencies.some(id => ownerIds.has(id)));
}

export function selectPlugins(config: ResolvedConfig, packs: readonly PackInfo[], registry: HookRegistry) {
  const applications = config.plugins.map((plugin, index) => {
    const selected = registry.select(packs, plugin, plugin.name, { packOnly: true });
    const owners = packs.filter(pack => selected.has(pack.id));

    return { index, plugin, owners };
  });

  native.validatePlugins(config.profile, applications.map(({ plugin, owners }) => ({
    name: plugin.name, packs: owners.map(pack => pack.id), ...plugin.requires,
  })));

  return applications.filter(application => application.owners.length > 0);
}
