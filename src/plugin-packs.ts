import { loadPlugin } from './config.ts';
import type { ResolvedConfig } from './config.ts';
import type { BuildPlugin, PackCondition, PackInfo } from './index.ts';

export function matchPacks(packs: readonly PackInfo[], when: PackCondition | undefined, name: string) {
  if (when === undefined) {
    return packs;
  }

  if (typeof when !== 'function') {
    throw new Error('Pack condition must be a function for plugin ' + name);
  }

  return packs.filter((pack) => {
    const matches = when(pack);

    if (typeof matches !== 'boolean') {
      throw new Error('Pack condition must return a boolean for ' + name + ' on ' + pack.id);
    }

    return matches;
  });
}

export function withLinkedPacks(owners: readonly PackInfo[], packs: readonly PackInfo[]) {
  const ids = new Set(owners.flatMap(pack => [pack.id, ...pack.dependencies]));
  const ownerIds = new Set(owners.map(pack => pack.id));

  return packs.filter(pack => ids.has(pack.id) || pack.dependencies.some(id => ownerIds.has(id)));
}

type SelectedPlugin = { plugin: BuildPlugin; owners: readonly PackInfo[] };

export async function selectPlugins(config: ResolvedConfig, packs: readonly PackInfo[], track: (file: string) => void) {
  const configured = await Promise.all(config.plugins.map(entry => loadPlugin(entry, config, track)));
  const explicit = configured.map(plugin => ({ plugin, owners: matchPacks(packs, plugin.when, plugin.name) }));
  const explicitNames = new Set(explicit.map(({ plugin }) => plugin.name));
  const implicit = new Map<string, { plugin: BuildPlugin; owners: PackInfo[]; considered: Set<string> }>();
  const pending = explicit.filter(application => application.owners.length > 0);

  for (const { plugin, owners } of pending) {
    for (const dependency of plugin.requires ?? []) {
      const requirement = dependency === 'i18n' ? { name: 'i18n', module: '@bedrock-core/i18n/builder' } : dependency;

      if (explicitNames.has(requirement.name)) {
        continue;
      }

      const related = requirement.includeLinked ? withLinkedPacks(owners, packs) : owners;
      const candidates = matchPacks(related, requirement.when, plugin.name);

      if (!candidates.length) {
        continue;
      }

      let entry = implicit.get(requirement.name);

      if (!entry) {
        const required = await loadPlugin({ module: requirement.module }, config, track);

        if (required.name !== requirement.name) {
          throw new Error(requirement.module + ' must provide the ' + requirement.name + ' plugin');
        }

        entry = { plugin: required, owners: [], considered: new Set() };
        implicit.set(requirement.name, entry);
      }

      const fresh = candidates.filter(pack => !entry.considered.has(pack.id));

      for (const pack of fresh) {
        entry.considered.add(pack.id);
      }

      const selected = matchPacks(fresh, entry.plugin.when, entry.plugin.name);

      if (selected.length) {
        entry.owners.push(...selected);
        pending.push({ plugin: entry.plugin, owners: selected });
      }
    }
  }

  return [...explicit, ...[...implicit.values()].map(({ plugin, owners }): SelectedPlugin => {
    const selected = new Set(owners.map(pack => pack.id));

    return { plugin, owners: packs.filter(pack => selected.has(pack.id)) };
  })].filter(application => application.owners.length > 0);
}
