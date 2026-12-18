import type { BuildPackHook, BuildPackOptions, BuildPlugin, FileRef, HookPattern, PackArtifacts, PackFilter, PackInfo, PackSelection } from './index.ts';
import type { RegisteredRule } from './jobs.ts';
import type { HookOrder } from './index.ts';
import { native, type Pack } from './native.ts';
import { packRelative } from './pack-manifests.ts';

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

// Only send the common, syntax-compatible subset to Rust. JS owns flags,
// lookarounds, backreferences and character classes with JS-specific semantics.
function nativePatterns(patterns: (string | RegExp)[], packs: readonly PackInfo[]) {
  const globs: string[] = [];
  const regex: string[] = [];
  const fallback: RegExp[] = [];

  for (const value of patterns) {
    if (typeof value === 'string') {
      globs.push(value);
    } else if (!value.flags && /^(?:[\w^$-]|\\[./]|\[[a-zA-Z0-9_]+\]|\?)+$/.test(value.source)) {
      regex.push(value.source.replaceAll('\\/', '/'));
    } else {
      fallback.push(value);
    }
  }

  const extra = fallback.length
    ? packs.flatMap(pack => pack.files.filter(file => fallback.some((expression) => {
        if (expression.global || expression.sticky) {
          expression.lastIndex = 0;
        }

        return expression.test(file.path);
      })).map(file => file.path))
    : undefined;

  return { globs, regex, extra };
}

export class HookRegistry {
  readonly #registry: InstanceType<typeof native.HookRegistry>;

  constructor(root: string, packs: readonly Pack[], manifest: (file: FileRef) => boolean) {
    this.#registry = new native.HookRegistry(packs.map((pack) => {
      const prefix = packRelative(root, pack.root);
      const entries = new Set(pack.entries.map(entry => entry.source));

      return {
        id: pack.id, kind: pack.kind, paths: pack.files.map(file => file.path),
        prefix: prefix ? prefix + '/' : '',
        entries: pack.files.flatMap((file, i) => entries.has(file.path) ? [i] : []),
        manifests: pack.files.flatMap((file, i) => manifest(file) ? [i] : []),
      };
    }));
  }

  select(owners: readonly PackInfo[], hook: PackSelection, name: string,
    { packOnly = false, projectRelative = false, readManifests = false } = {}) {
    const { filter } = hook;

    if (filter !== undefined && (!filter || typeof filter !== 'object' || Array.isArray(filter)
      || Object.keys(filter).some(key => key !== 'kind' && key !== 'id')
      || (filter.kind !== undefined && !['resource', 'behavior'].includes(filter.kind)))) {
      throw new Error('Invalid pack filter for ' + name);
    }

    const { include, exclude } = filePatterns(filter?.id, name);
    const byId = new Map(owners.map(pack => [pack.id, pack]));
    const matches = this.#registry.select([...byId.keys()], {
      kind: filter?.kind, packOnly, projectRelative, readManifests,
      include: include && nativePatterns(include, owners),
      exclude: exclude.length ? nativePatterns(exclude, owners) : undefined,
    });
    const selections = new Map<string, FileRef[]>();

    for (const { pack: id, files } of matches) {
      const pack = byId.get(id)!;

      if (eligible(pack, hook, name)) {
        selections.set(id, files.map(index => pack.files[index]));
      }
    }

    return selections;
  }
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

export function packRules(plugin: BuildPlugin, owners: readonly PackInfo[], registry: HookRegistry): RegisteredRule[] {
  const { name, buildPack } = plugin;
  const hooks: readonly BuildPackHook[] = buildPack === undefined ? [] : Array.isArray(buildPack) ? buildPack : [buildPack];

  return hooks.map((entry) => {
    const hook: BuildPackOptions = typeof entry === 'function' ? { handler: entry } : entry;

    if (!hook || typeof hook.handler !== 'function' || ![undefined, null, 'pre', 'post'].includes(hook.order)
      || (hook.cache !== undefined && typeof hook.cache !== 'string')) {
      throw new Error('Invalid buildPack hook for ' + name);
    }

    const { filter, artifacts } = hook;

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
      name, files: registry.select(owners, hook, name, hook), rule: hook, project, schedule,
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

export function ordered<T>(items: T[], order: (item: T) => HookOrder | undefined = item => (item as { order?: HookOrder }).order) {
  if (items.length > 1) {
    const priorities = items.map(item => order(item) ?? null);

    if (priorities.some(Boolean)) {
      const sorted = native.hookOrder(priorities).map(index => items[index]);

      for (const [index, item] of sorted.entries()) {
        items[index] = item;
      }
    }
  }

  return items;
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
