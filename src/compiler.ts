import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, extname, isAbsolute, join, normalize, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Plugin, RolldownBuild } from 'rolldown';
import { rolldown, RolldownMagicString, VERSION } from 'rolldown';
import { parseSync, Visitor } from 'rolldown/utils';
import type { BuildCache, InputTrace } from './cache.ts';
import { digest, observeModuleAncestors } from './cache.ts';
import type { EvaluatedModule, FileContext, FileRef, ModuleEvaluationOptions, PluginContext, ScriptOptions, VirtualModule } from './index.ts';
import { jsonExtension, jsonOutputPath } from './json.ts';
import type { ModuleEmission, ModuleTransforms, RegisteredModuleRule } from './module-transforms.ts';
import type { Pack, ScriptEntry } from './native.ts';
import { native } from './native.ts';
import { minecraftModule } from './minecraft.ts';

type Evaluation = Awaited<ReturnType<FileContext['evaluate']>>;

export const extensions = ['.tsx', '.ts', '.jsx', '.js', '.mts', '.mjs', '.json', '.jsonc', '.json5'];

const commonNativeModules = ['@minecraft/server', '@minecraft/server-ui', '@minecraft/server-admin',
  '@minecraft/server-net', '@minecraft/server-gametest', '@minecraft/server-editor',
  '@minecraft/server-graphics', '@minecraft/debug-utilities', '@minecraft/common'];

export const javascript: PluginContext['javascript'] = { parseSync, Visitor, RolldownMagicString };

export interface ScopedHook {
  plugin: Plugin;
  index?: number;
  packs?: readonly string[];
  target: 'runtime' | 'build-time';
}

// Resolve reserved imports and generated modules before user hooks in every order group.
function hostPlugins(...plugins: Plugin[]): Plugin[] {
  return plugins.map(plugin => ({
    ...plugin,
    ...(typeof plugin.resolveId === 'function' ? { resolveId: { order: 'pre' as const, handler: plugin.resolveId } } : {}),
    ...(typeof plugin.load === 'function' ? { load: { order: 'pre' as const, handler: plugin.load } } : {}),
  }));
}

export function sourceKey(file: string): string {
  const resolved = normalize(file);

  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export interface JsonArtifactModule {
  code: string;
  path?: string;
}

export class Compiler {
  readonly #virtual: ReadonlyMap<string, ReadonlyMap<string, VirtualModule>>;
  readonly #project: string;
  readonly #packScripts: ReadonlyMap<string, ScriptOptions>;
  readonly #hooks: readonly ScopedHook[];
  readonly #indices = new Map<Plugin, number>();
  readonly #nativeModules: Set<string>;
  readonly #overlay: ReadonlyMap<string, string>;
  readonly #artifacts: ReadonlyMap<string, JsonArtifactModule>;
  readonly #cache: BuildCache;
  readonly #modules: ModuleTransforms;
  readonly compilations: { id: string; status: 'executed' | 'cached' }[] = [];
  readonly #evaluations = new Map<string, ReturnType<Compiler['compileAndEvaluate']>>();

  constructor(project: string, packs: readonly Pack[], packScripts: ReadonlyMap<string, ScriptOptions>, hooks: readonly ScopedHook[], overlay: ReadonlyMap<string, string>, artifacts: ReadonlyMap<string, JsonArtifactModule>, cache: BuildCache, modules: ModuleTransforms, virtualModules: ReadonlyMap<string, ReadonlyMap<string, VirtualModule>> = new Map()) {
    this.#virtual = virtualModules;
    this.#project = project;
    this.#packScripts = packScripts;
    this.#hooks = hooks;

    for (const hook of hooks) {
      this.#indices.set(hook.plugin, hook.index ?? Number.MAX_SAFE_INTEGER);
    }

    this.#overlay = overlay;
    this.#artifacts = artifacts;
    this.#cache = cache;
    this.#modules = modules;
    this.#nativeModules = new Set([...commonNativeModules, ...packs.flatMap(pack => pack.externals)]);
  }

  #generated(pack: Pack, virtual: ReadonlyMap<string, VirtualModule>, trace: InputTrace): Plugin {
    const virtualPrefix = '\0bedrock-core-builder:';

    return {
      name: 'bedrock-core-builder:generated-modules',
      resolveId(source) {
        if (source.startsWith('.') || isAbsolute(source) || source.startsWith('\0')) {
          return null;
        }

        const module = virtual.get(source);

        trace.value('module', pack.id + ':' + source, module);

        return module ? virtualPrefix + module.id : null;
      },
      load(id) {
        const module = id.startsWith(virtualPrefix) ? virtual.get(id.slice(virtualPrefix.length)) : undefined;

        return module ? { code: module.code, moduleType: module.moduleType ?? 'js' } : null;
      },
    };
  }

  async bundle(pack: Pack, entry: ScriptEntry, virtual: ReadonlyMap<string, VirtualModule>, outputDirectory: string) {
    const { rolldown: extra, ...settings } = this.#packScripts.get(pack.id) ?? {};
    const hooks = [...this.#plugins(pack, 'runtime'), ...(extra?.plugins ?? [])];
    const rules = this.#modules.rules(pack, 'runtime');
    const transforms = this.#modules.identity(pack, rules);
    const beforeEntry = [...new Set(virtual.values())].filter(module => module.beforeEntry).map(module => module.id);

    return this.#cache.run(
      ['runtime', VERSION, this.#project, pack.id, pack.root, pack.externals, [...this.#nativeModules], entry, outputDirectory, settings, transforms, beforeEntry],
      !hooks.length && this.#modules.reusable(rules),
      trace => this.#bundle(pack, entry, virtual, beforeEntry, outputDirectory, settings, hooks, rules, trace),
    );
  }

  async #bundle(pack: Pack, entry: ScriptEntry, virtual: ReadonlyMap<string, VirtualModule>, beforeEntry: readonly string[], outputDirectory: string, settings: ScriptOptions, hooks: readonly Plugin[], rules: readonly RegisteredModuleRule[], trace: InputTrace) {
    const nativeModules = this.#nativeModules;
    const declaredModules = new Set(pack.externals);
    const inputs = new Set<string>();
    const emissions: ModuleEmission[] = [];
    const { tsconfig, generatedImports, minify = false, sourcemap = false } = settings;
    const sourcePath = join(pack.root, entry.source);
    const entryId = sourceKey(sourcePath);

    await this.#observeEntry(trace, sourcePath, tsconfig);
    const bundle = await rolldown({
      cwd: this.#project,
      tsconfig: tsconfig ? resolve(this.#project, tsconfig) : undefined,
      onLog: this.#log(trace),
      input: sourcePath,
      platform: 'neutral',
      external: source => declaredModules.has(source),
      resolve: { mainFields: ['module', 'main'], extensions },
      plugins: [...hostPlugins({
        name: 'bedrock-core-builder:runtime-imports',
        transform(code, id) {
          if (!beforeEntry.length || !isAbsolute(id) || sourceKey(id) !== entryId) {
            return null;
          }

          const source = new RolldownMagicString(code);
          const imports = beforeEntry.map(module => 'import ' + JSON.stringify(module) + ';\n').join('');
          const shebang = code.startsWith('#!') ? code.indexOf('\n') + 1 : 0;

          source.appendLeft(shebang, imports);

          return { code: source.toString(), map: source.generateMap({ source: id, includeContent: true }) };
        },
        resolveId(source) {
          if (isBuiltin(source)) {
            this.error('Node built-in cannot run in Minecraft: ' + source);
          }

          if (nativeModules.has(source) && !declaredModules.has(source)) {
            this.error('Declare ' + source + ' in the manifest dependencies for ' + pack.id);
          }

          return null;
        },
      }, this.#generated(pack, virtual, trace), this.#files(inputs, trace, generatedImports)),
      ...this.#ordered(pack, 'runtime', rules, trace, emissions, hooks)],
    });

    try {
      const result = await bundle.generate({
        format: 'esm',
        entryFileNames: entry.output,
        dir: outputDirectory,
        codeSplitting: false,
        minify,
        sourcemap,
      });

      return {
        files: result.output.map(file => ({
          path: file.fileName, content: file.type === 'chunk' ? file.code : file.source,
        })),
        inputs: [...inputs],
        emissions,
      };
    } finally {
      await this.#finish(bundle, trace);
    }
  }

  async evaluate(pack: Pack, file: FileRef, name = 'default', trace?: InputTrace, emit?: (emissions: ModuleEmission[]) => void): Promise<Evaluation> {
    const { value } = await this.evaluateModule(pack, file, { export: name }, trace, emit);
    const json = JSON.stringify(value);

    if (json === undefined) {
      throw new Error(file.path + ' export ' + name + ' is not JSON-serializable');
    }

    return JSON.parse(json) as Evaluation;
  }

  async evaluateModule(pack: Pack, file: FileRef, options: ModuleEvaluationOptions = {}, requested?: InputTrace, emit?: (emissions: ModuleEmission[]) => void) {
    const key = JSON.stringify([pack.id, file.absolutePath, options.entryCode, options.sourceOverrides, options.moduleGraph, options.inject, options.tsconfig, options.aliases, options.fallbackModules, options.generatedImports, options.minecraft]);
    let work = this.#evaluations.get(key);

    if (!work) {
      work = this.compileAndEvaluate(pack, file, options);
      this.#evaluations.set(key, work);
    }

    const { exports, inputs, trace, emissions, modules } = await work;

    requested?.merge(trace);
    const name = options.export ?? 'default';

    if (!Object.hasOwn(exports, name)) {
      throw new Error(file.path + ' must export ' + name);
    }

    emit?.(emissions);

    return { value: exports[name], inputs, modules };
  }

  updateOverlay() {
    this.#evaluations.clear();
  }

  private async compileAndEvaluate(pack: Pack, file: FileRef, options: ModuleEvaluationOptions) {
    const tsconfig = options.tsconfig ?? this.#packScripts.get(pack.id)?.tsconfig;
    const hooks = this.#plugins(pack, 'build-time');
    const rules = this.#modules.rules(pack, 'build-time');
    const transforms = this.#modules.identity(pack, rules);
    const { value, trace, status } = await this.#cache.run(
      ['build-time', VERSION, this.#project, pack.id, file.absolutePath, [...this.#nativeModules],
        tsconfig, options.entryCode, options.sourceOverrides, options.moduleGraph, options.inject, options.aliases, options.fallbackModules, options.generatedImports, options.minecraft, transforms],
      !hooks.length && this.#modules.reusable(rules),
      trace => this.#compileTemplate(pack, file, tsconfig, options, hooks, rules, trace),
    );

    this.compilations.push({ id: 'template:' + pack.id + ':' + file.path, status });

    const directory = await mkdtemp(join(tmpdir(), 'bedrock-core-builder-eval-'));

    try {
      const module = join(directory, 'entry.mjs');

      await writeFile(module, value.code);
      const exports: Record<string, unknown> = await import(pathToFileURL(module).href);

      return { exports, inputs: value.inputs, trace, emissions: value.emissions, modules: value.modules };
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  async #compileTemplate(pack: Pack, file: FileRef, tsconfig: string | undefined, options: ModuleEvaluationOptions,
    hooks: readonly Plugin[], rules: readonly RegisteredModuleRule[], trace: InputTrace) {
    const nativeModules = this.#nativeModules;
    const virtualEntry = '\0bedrock-core-builder:evaluation-entry';
    const overrides = new Map(Object.entries(options.sourceOverrides ?? {}).map(([file, text]) => [sourceKey(file), text]));
    const minecraftPrefix = '\0bedrock-core-builder:minecraft:';
    const minecraft = new Map<string, Promise<Awaited<ReturnType<typeof minecraftModule>>>>();
    const aliases = Object.fromEntries(Object.entries(options.aliases ?? {}).filter(([name]) =>
      !options.minecraft || !nativeModules.has(name) || !name.startsWith('@minecraft/')));
    const project = this.#project;
    const modules: Record<string, EvaluatedModule> | undefined = options.moduleGraph ? Object.create(null) : undefined;
    const inputs = new Set<string>();
    const emissions: ModuleEmission[] = [];

    await this.#observeEntry(trace, file.absolutePath, tsconfig);
    const bundle = await rolldown({
      cwd: this.#project,
      tsconfig: tsconfig ? resolve(this.#project, tsconfig) : undefined,
      onLog: this.#log(trace),
      input: options.entryCode === undefined ? file.absolutePath : virtualEntry,
      platform: 'node',
      resolve: { alias: aliases, extensions },
      transform: { inject: options.inject },
      plugins: [...hostPlugins({
        name: 'bedrock-core-builder:build-time-imports',
        generateBundle() {
          if (!modules) {
            return;
          }

          for (const id of this.getModuleIds()) {
            const info = this.getModuleInfo(id);

            if (!info) {
              continue;
            }

            const code = info.code ?? '';

            modules[id] = {
              digest: digest(code), imports: [...info.importedIds, ...info.dynamicallyImportedIds].sort(),
              external: !isAbsolute(id) && !id.startsWith('\0'), dynamic: /\b(?:Date\.now|Math\.random|process\.|fetch\s*\()/.test(code),
            };
          }
        },
        async load(id) {
          if (id === virtualEntry) {
            return options.entryCode;
          }

          if (id.startsWith(minecraftPrefix)) {
            const generated = await minecraft.get(id);

            if (!generated) {
              this.error('Unknown generated Minecraft module: ' + id);
            }

            inputs.add(generated.declaration);

            return { code: generated.code, moduleType: 'ts' };
          }

          if (!isAbsolute(id)) {
            return null;
          }

          const code = overrides.get(sourceKey(id));

          if (code === undefined) {
            return null;
          }

          await trace.file(id);
          const extension = extname(id).toLowerCase();
          const moduleType = extension === '.tsx'
            ? 'tsx'
            : extension === '.jsx'
              ? 'jsx'
              : /\.[cm]?ts$/.test(extension) ? 'ts' : 'js';

          return { code, moduleType };
        },
        async resolveId(source, _importer, resolveOptions) {
          if (source === virtualEntry) {
            return source;
          }

          if (nativeModules.has(source)) {
            const alias = options.aliases?.[source];

            if (options.minecraft && source.startsWith('@minecraft/')) {
              const id = minecraftPrefix + source;

              if (!minecraft.has(id)) {
                minecraft.set(id, minecraftModule(source, file.absolutePath, project, trace, alias));
              }

              return id;
            }

            if (alias && isAbsolute(alias)) {
              return alias;
            }

            this.error('Minecraft native module cannot run during build-time evaluation: ' + source);
          }

          const fallback = options.fallbackModules?.[source];

          if (fallback) {
            return await this.resolve(source, file.absolutePath, { ...resolveOptions, skipSelf: true }) ?? fallback;
          }

          return null;
        },
      }, this.#generated(pack, this.#virtual.get(pack.id) ?? new Map(), trace), this.#files(inputs, trace, options.generatedImports, options.aliases)),
      ...this.#ordered(pack, 'build-time', rules, trace, emissions, hooks)],
    });

    try {
      // CommonJS dependencies can require Node built-ins from the resulting ESM.
      const { output } = await bundle.generate({
        format: 'esm', codeSplitting: false,
        banner: 'import { createRequire as __builderCreateRequire } from \'node:module\'; const require = __builderCreateRequire(import.meta.url);',
      });

      if (output.length !== 1 || output[0].type !== 'chunk') {
        throw new Error('Build-time evaluation expects one executable module: ' + file.path);
      }

      return { code: output[0].code, inputs: [...inputs], emissions, modules };
    } finally {
      await this.#finish(bundle, trace);
    }
  }

  async #observeEntry(trace: InputTrace, entry: string, tsconfig?: string) {
    await Promise.all([
      observeModuleAncestors(trace, entry),
      trace.file(entry),
      ...(tsconfig ? [trace.tsconfig(resolve(this.#project, tsconfig))] : []),
    ]);
  }

  #log(trace: InputTrace): NonNullable<Parameters<typeof rolldown>[0]['onLog']> {
    return (level, log, handler) => {
      trace.reusable = false;
      handler(level, log);
    };
  }

  async #finish(bundle: RolldownBuild, trace: InputTrace) {
    try {
      const paths = await bundle.watchFiles;

      await Promise.all(paths.filter(isAbsolute).map(file => trace.file(file)));
    } finally {
      await bundle.close();
    }
  }

  #files(inputs: Set<string>, trace: InputTrace, aliases: Readonly<Record<string, string>> = {},
    moduleAliases: Readonly<Record<string, string>> = {}): Plugin {
    const files = this.#overlay;
    const artifacts = this.#artifacts;
    const prefix = '\0bedrock-core-builder:artifact:';
    const artifactImport = 'virtual:artifact/';
    const project = this.#project;

    return {
      name: 'bedrock-core-builder:staged-files',
      async resolveId(source, importer) {
        if (source.startsWith(artifactImport) || Object.hasOwn(aliases, source)) {
          const id = source.startsWith(artifactImport) ? source.slice(artifactImport.length) : aliases[source];
          const artifact = artifacts.get(id);

          trace.value('artifact', id, artifact);

          if (artifact === undefined) {
            this.error('Missing generated artifact ' + id + ' for ' + source);
          }

          return artifact.path ?? prefix + id;
        }

        const path = isAbsolute(source)
          ? normalize(source)
          : importer && isAbsolute(importer) && source.startsWith('.')
            ? resolve(dirname(importer), source)
            : undefined;

        if (path) {
          const key = sourceKey(path);
          const staged = files.get(key);

          trace.value('overlay', key, staged);

          if (staged !== undefined) {
            return path;
          }

          await observeResolution(trace, path);
        } else if (Object.hasOwn(moduleAliases, source) && isAbsolute(moduleAliases[source])) {
          await observeResolution(trace, moduleAliases[source]);
        } else if (importer && !isBuiltin(source) && !source.startsWith('\\0')) {
          // Package exports, package aliases and resolver hooks can observe extra inputs.
          trace.reusable = false;
        } else if (!importer) {
          await observeResolution(trace, resolve(project, source));
        }

        return null;
      },
      async load(id) {
        if (isAbsolute(id)) {
          const key = sourceKey(id);
          const value = files.get(key);

          trace.value('overlay', key, value);

          if (value !== undefined) {
            return jsonExtension.test(id) ? { code: value, moduleType: 'json' } : { code: value };
          }

          await Promise.all([trace.file(id), observeModuleAncestors(trace, id)]);

          if (jsonExtension.test(id)) {
            const outputKey = sourceKey(jsonOutputPath(id));
            const staged = files.get(outputKey);

            trace.value('overlay', outputKey, staged);
            const code = staged ?? native.normalizeJson(await readFile(id), id);

            return { code, moduleType: 'json' };
          }
        } else if (id.startsWith(prefix)) {
          const value = artifacts.get(id.slice(prefix.length))?.code;

          return value === undefined ? null : { code: value, moduleType: 'json' };
        }

        return null;
      },
      moduleParsed(info) {
        if (isAbsolute(info.id)) {
          inputs.add(normalize(info.id));
        }
      },
    };
  }

  #ordered(pack: Pack, target: ScopedHook['target'], rules: readonly RegisteredModuleRule[], trace: InputTrace,
    emissions: ModuleEmission[], hooks: readonly Plugin[]) {
    const modules = this.#modules.plugins(pack, target, rules, trace, emissions);

    return [...modules.map((plugin, i) => ({ plugin, index: rules[i].index ?? 0 })),
      ...hooks.map(plugin => ({ plugin, index: this.#indices.get(plugin) ?? Number.MAX_SAFE_INTEGER }))]
      .sort((a, b) => a.index - b.index).map(entry => entry.plugin);
  }

  #plugins(pack: Pack, target: ScopedHook['target']): Plugin[] {
    return this.#hooks.filter(hook => hook.target === target && (hook.packs?.includes(pack.id) ?? true)).map(hook => hook.plugin);
  }
}

async function observeResolution(trace: InputTrace, path: string) {
  const extension = extname(path);
  const variants = extension === '.js'
    ? [path, path.slice(0, -3) + '.ts', path.slice(0, -3) + '.tsx']
    : extension === '.mjs'
      ? [path, path.slice(0, -4) + '.mts']
      : extension === '.cjs'
        ? [path, path.slice(0, -4) + '.cts']
        : extension ? [path] : [path, ...extensions.map(ext => path + ext)];

  await Promise.all(variants.map(file => trace.path(file)));

  if (await stat(path).then(info => info.isDirectory(), () => false)) {
    trace.reusable = false;
  }
}
