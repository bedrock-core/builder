import type { BuildHooks, BuildPlugin, FileRef, PackInfo, PluginContext, HookOrder, PackSelection, GeneratePackContext, PublishedPackContext, TransformFileContext } from './index.ts';
import { eligible, entries, type HookRegistry, ordered, parallel } from './hooks.ts';
import type { selectPlugins } from './plugin-packs.ts';

type Application = ReturnType<typeof selectPlugins>[number];
type Declaration = { name: string; order?: HookOrder };
type Task = Declaration & { run(): Promise<void> };
type Selected = Declaration & { pack: PackInfo };
type FileTransform = Selected & {
  files: readonly FileRef[];
  run(context: TransformFileContext, content: string): Promise<string | null | void>;
  api: PluginContext;
};

export function selectedPacks(packs: readonly PackInfo[], hook: PackSelection, name: string) {
  if (hook.filter !== undefined && (!hook.filter || typeof hook.filter !== 'object' || Array.isArray(hook.filter)
    || Object.keys(hook.filter).some(key => key !== 'kind')
    || (hook.filter.kind !== undefined && !['resource', 'behavior'].includes(hook.filter.kind)))) {
    throw new Error('Invalid pack kind filter for ' + name);
  }

  return packs.filter(pack => eligible(pack, hook, name));
}

export class Lifecycle {
  concurrency = 1;
  resolutions: Declaration[] = [];
  starts: Task[] = [];
  ends: (Declaration & { run(error?: Error): Promise<void> })[] = [];
  cleanups: Task[] = [];
  transforms: FileTransform[] = [];
  generators: (Selected & { run(context: GeneratePackContext): Promise<void> })[] = [];
  writers: (Selected & { run(context: PublishedPackContext): Promise<void> })[] = [];

  async resolve(applications: Application[], context: Omit<PluginContext, 'selectedPacks'>) {
    const groups = applications.map(application => ({
      ...application, api: Object.freeze({ ...context, selectedPacks: Object.freeze([...application.owners]) }),
      declarations: [application.plugin] as BuildPlugin[],
    }));

    const tasks = ordered(groups.flatMap(group => entries(group.plugin.configResolved, 'configResolved')
      .map(hook => ({ ...hook, group }))));
    const results: (BuildHooks | void)[] = [];

    this.resolutions = tasks.map(({ group, order }) => ({ name: group.plugin.name, order }));

    try {
      await parallel(tasks, this.concurrency, async (task, index) => {
        const { group, handler } = task;
        const result = await handler.call(group.api, group.api);

        if (result !== undefined && (!result || typeof result !== 'object' || Array.isArray(result))) {
          throw new Error(group.plugin.name + '.configResolved must return hooks or nothing');
        }

        results[index] = result;
      });
    } finally {
      for (const [index, result] of results.entries()) {
        if (result) {
          const { group } = tasks[index];

          group.declarations.push({ ...result, name: group.plugin.name });
        }
      }

      for (const { declarations, api } of groups) {
        for (const plugin of declarations) {
          this.cleanup(plugin.name, plugin, api);
        }
      }
    }

    return groups.flatMap(group => group.declarations.map(plugin => ({ ...group, plugin })));
  }

  cleanup(name: string, hooks: BuildHooks, api: PluginContext) {
    for (const hook of entries(hooks.closeBuilder, 'closeBuilder')) {
      this.cleanups.push({ name, order: hook.order, run: async () => hook.handler.call(api, api) });
    }
  }

  register(plugin: BuildPlugin, owners: readonly PackInfo[], api: PluginContext, registry: HookRegistry) {
    for (const hook of entries(plugin.buildStart, 'buildStart')) {
      this.starts.push({ name: plugin.name, order: hook.order, run: async () => hook.handler.call(api, api) });
    }

    for (const hook of entries(plugin.buildEnd, 'buildEnd')) {
      this.ends.push({ name: plugin.name, order: hook.order, run: async error => hook.handler.call(api, error) });
    }

    for (const hook of entries(plugin.transformFile, 'transformFile')) {
      const selected = registry.select(owners, hook, plugin.name);

      for (const pack of owners) {
        const files = selected.get(pack.id);

        if (!files?.length) {
          continue;
        }

        this.transforms.push({ name: plugin.name, pack, files, order: hook.order, api,
          run: async (context, content) => hook.handler.call(context, content, context.file.path) });
      }
    }

    for (const hook of entries(plugin.generatePack, 'generatePack')) {
      for (const pack of selectedPacks(owners, hook, plugin.name)) {
        this.generators.push({ name: plugin.name, pack, order: hook.order, run: async context => hook.handler.call(context, context) });
      }
    }

    for (const hook of entries(plugin.writePack, 'writePack')) {
      for (const pack of selectedPacks(owners, hook, plugin.name)) {
        this.writers.push({ name: plugin.name, pack, order: hook.order, run: async context => hook.handler.call(context, context) });
      }
    }
  }

  async start() {
    await parallel(ordered(this.starts), this.concurrency, task => task.run());
  }

  async end(error?: Error) {
    await parallel(ordered(this.ends), this.concurrency, task => task.run(error));
  }

  async [Symbol.asyncDispose]() {
    await parallel(ordered(this.cleanups), this.concurrency, task => task.run());
  }
}
