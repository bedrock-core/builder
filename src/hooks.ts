import type { BuildPackHook, BuildPackOptions, BuildPlugin, FileRef, HookPattern, PackArtifacts, PackFilter, PackInfo } from './index.ts';
import type { RegisteredRule } from './jobs.ts';
import type { HookOrder } from './index.ts';
import { native } from './native.ts';

function patterns(value: HookPattern | undefined, name: string): (string | RegExp)[] {
  const entries = value === undefined ? [] : typeof value === 'string' || value instanceof RegExp ? [value] : value;

  if (!Array.isArray(entries) || entries.some(entry => typeof entry !== 'string' && !(entry instanceof RegExp))) {
    throw new Error('Invalid ID filter for ' + name);
  }

  return entries.map(entry => entry instanceof RegExp && (entry.global || entry.sticky)
    ? new RegExp(entry)
    : entry);
}

function filePatterns(id: PackFilter['id'], name: string) {
  if (id === undefined || typeof id === 'string' || id instanceof RegExp || Array.isArray(id)) {
    return { include: id === undefined ? undefined : patterns(id, name), exclude: [] };
  }

  if (!id || typeof id !== 'object' || Object.keys(id).some(key => key !== 'include' && key !== 'exclude')) {
    throw new Error('Invalid ID filter for ' + name);
  }

  return {
    include: 'include' in id && id.include !== undefined ? patterns(id.include, name) : undefined,
    exclude: patterns('exclude' in id ? id.exclude : undefined, name),
  };
}

function matches(paths: string[], entries: (string | RegExp)[]) {
  const globs = entries.filter(entry => typeof entry === 'string');
  const expressions = entries.filter(entry => entry instanceof RegExp);
  const result = new Set(globs.length ? native.matchFiles(paths, globs) : []);

  if (expressions.length) {
    for (const path of paths) {
      if (expressions.some((expression) => {
        if (expression.global || expression.sticky) {
          expression.lastIndex = 0;
        }

        return expression.test(path);
      })) {
        result.add(path);
      }
    }
  }

  return result;
}

function validateArtifacts(name: string, value: PackArtifacts) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.entries(value).some(([key, ids]) =>
      !['requires', 'imports', 'importPrefixes', 'produces', 'producesPrefixes'].includes(key)
      || (ids !== undefined && (!Array.isArray(ids) || ids.some(id => typeof id !== 'string' || !id.trim()))))) {
    throw new Error('Invalid buildPack artifacts for ' + name + '. Declare arrays of artifact IDs or prefixes.');
  }

  return value;
}

export function packRules(plugin: BuildPlugin, owners: readonly PackInfo[]): RegisteredRule[] {
  const { name, buildPack } = plugin;
  const hooks: readonly BuildPackHook[] = buildPack === undefined ? [] : Array.isArray(buildPack) ? buildPack : [buildPack];

  return hooks.map((entry) => {
    const hook: BuildPackOptions = typeof entry === 'function' ? { handler: entry } : entry;

    if (!hook || typeof hook.handler !== 'function' || ![undefined, null, 'pre', 'post'].includes(hook.order)
      || (hook.cache !== undefined && typeof hook.cache !== 'string')) {
      throw new Error('Invalid buildPack hook for ' + name);
    }

    const { filter, artifacts } = hook;

    const select = fileSelector(filter, name);
    const schedule = typeof artifacts === 'function'
      ? (pack: PackInfo) => validateArtifacts(name, artifacts(pack))
      : artifacts === undefined ? undefined : validateArtifacts(name, artifacts);

    const id = filter?.id;
    let project;

    if (hook.projectRelative) {
      const explicit = typeof id === 'object' && id && !(id instanceof RegExp) && !Array.isArray(id);
      const include = patterns(explicit ? ('include' in id ? id.include : undefined) : id as HookPattern, name);
      const exclude = patterns(explicit && 'exclude' in id ? id.exclude : undefined, name);

      if (!include.length || !include.every(entry => typeof entry === 'string') || !exclude.every(entry => typeof entry === 'string')) {
        throw new Error('Project-relative filters require include globs for ' + name);
      }

      project = { include, exclude };
    }

    return {
      name, packs: owners.filter(pack => eligible(pack, hook, name)).map(pack => pack.id),
      rule: hook, project, schedule, select,
    };
  });
}

export function scriptHooks(plugin: BuildPlugin) {
  const handlers = [
    ...entries(plugin.resolveId, 'resolveId').map(hook => ({ key: 'resolveId' as const, hook })),
    ...entries(plugin.load, 'load').map(hook => ({ key: 'load' as const, hook })),
    ...entries(plugin.transform, 'transform').map(hook => ({ key: 'transform' as const, hook })),
  ];

  for (const { key, hook } of handlers) {
    const { filter, includeLinked } = hook;
    const label = plugin.name + '.' + key;
    const allowed = key === 'transform' ? ['kind', 'target', 'id', 'code', 'moduleType'] : ['kind', 'target', 'id'];

    if (('cache' in hook && hook.cache !== undefined && (key !== 'transform' || typeof hook.cache !== 'string'))
      || (includeLinked !== undefined && typeof includeLinked !== 'boolean')) {
      throw new Error('Invalid options for ' + label);
    }

    if (filter === undefined) {
      continue;
    }

    if (!filter || typeof filter !== 'object' || Array.isArray(filter)
      || (filter.target !== undefined && !['runtime', 'build-time'].includes(filter.target))
      || Object.keys(filter).some(key => !allowed.includes(key))) {
      throw new Error('Invalid filter for ' + label);
    }

    const { include, exclude } = filePatterns(filter.id, label);

    if (key === 'resolveId' && [...include ?? [], ...exclude].some(id => typeof id === 'string')) {
      throw new Error(label + ' requires regular expressions for ID filters');
    }

    if ('code' in filter) {
      filePatterns(filter.code, label);
    }

    if ('moduleType' in filter && filter.moduleType !== undefined) {
      const types = list(filter.moduleType);

      if (!types.length || types.some(type => typeof type !== 'string' || !type)) {
        throw new Error('Invalid module type filter for ' + label);
      }
    }
  }

  return handlers;
}

export function priority({ rule }: RegisteredRule) {
  return rank(rule.order);
}

export function fileSelector(filter: PackFilter | undefined, name: string) {
  if (filter !== undefined && (!filter || typeof filter !== 'object' || Array.isArray(filter)
    || Object.keys(filter).some(key => key !== 'kind' && key !== 'id')
    || (filter.kind !== undefined && !['resource', 'behavior'].includes(filter.kind)))) {
    throw new Error('Invalid pack filter for ' + name);
  }

  const { include, exclude } = filePatterns(filter?.id, name);

  return (files: readonly FileRef[]) => {
    if (include === undefined && !exclude.length) {
      return files;
    }

    const paths = files.map(file => file.path);
    const selected = include === undefined ? undefined : matches(paths, include);
    const excluded = matches(paths, exclude);

    return files.filter(file => (!selected || selected.has(file.path)) && !excluded.has(file.path));
  };
}

export function eligible(pack: PackInfo, scope: { filter?: { kind?: string }; when?: (pack: PackInfo) => boolean }, name: string) {
  if (scope.filter?.kind && scope.filter.kind !== pack.kind) {
    return false;
  }

  if (scope.when === undefined) {
    return true;
  }

  if (typeof scope.when !== 'function') {
    throw new Error('Pack condition must be a function for plugin ' + name);
  }

  const result = scope.when(pack);

  if (typeof result !== 'boolean') {
    throw new Error('Pack condition must return a boolean for ' + name + ' on ' + pack.id);
  }

  return result;
}

export function list<T>(value: T | readonly T[] | undefined): readonly T[] {
  return value === undefined ? [] : Array.isArray(value) ? value : [value as T];
}

type Handler = (...args: never[]) => unknown;

export function entries<T extends Handler | { handler: Handler; order?: HookOrder }>(
  value: T | readonly T[] | undefined, name: string,
) {
  return list<T>(value).map((entry) => {
    const hook = (typeof entry === 'function' ? { handler: entry } : entry) as Exclude<T, Handler>;

    if (!hook || typeof hook.handler !== 'function' || ![undefined, null, 'pre', 'post'].includes(hook.order)) {
      throw new Error('Invalid hook ' + name);
    }

    return hook;
  });
}

export function rank(order?: HookOrder) {
  return order === 'pre' ? -1 : order === 'post' ? 1 : 0;
}

export function ordered<T extends { order?: HookOrder }>(items: T[]) {
  return items.sort((a, b) => rank(a.order) - rank(b.order));
}

/** Start in declaration order, settle every handler, then report errors in declaration order. */
export async function parallel<T, R>(items: readonly T[], concurrency: number, run: (item: T, index: number) => R | Promise<R>) {
  const values: R[] = [];
  const failures = new Map<number, unknown>();
  let next = 0;

  const worker = async () => {
    while (next < items.length) {
      const index = next++;

      try {
        values[index] = await run(items[index], index);
      } catch (error) {
        failures.set(index, error);
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));

  if (failures.size) {
    const errors = [...failures.keys()].sort((a, b) => a - b).map(index => failures.get(index));

    if (errors.length === 1) {
      throw errors[0];
    }

    throw new AggregateError(errors, errors.map(error => error instanceof Error ? error.message : String(error)).join('\n'));
  }

  return values;
}
