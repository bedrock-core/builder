import { readFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createRequire, registerHooks, stripTypeScriptTypes } from 'node:module';
import { availableParallelism } from 'node:os';
import { dirname, extname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { digest } from './cache.ts';
import type { ObserveFiles } from './cache.ts';
import type { BuildPlugin, PluginApplication, Profile, ProjectConfig, ScriptOptions } from './index.ts';
import type { NativePackLocation } from './native.ts';

export interface ResolvedConfig {
  path: string;
  root: string;
  profile: string;
  concurrency: number;
  output: string;
  packs: NativePackLocation[];
  scripts: ScriptOptions;
  manifestPaths: readonly string[];
  pretty: Profile['pretty'];
  artwork: Profile['artwork'];
  plugins: NonNullable<ProjectConfig['plugins']>;
}

const extensions = ['.mts', '.ts', '.mjs', '.js', '.cts', '.cjs'];
const candidateNames = ['config', 'pack.config'].flatMap(name => extensions.map(extension => name + extension));

export async function resolveConfig(configPath?: string, selectedProfile?: string, track?: (file: string) => void): Promise<ResolvedConfig> {
  const path = configPath ? resolve(configPath) : await discoverConfig();

  if (!extensions.includes(extname(path))) {
    throw new Error('Expected a JavaScript or TypeScript configuration: ' + path);
  }

  track?.(path);
  const config: ProjectConfig = (await import(pathToFileURL(path).href)).default;

  if (!config || typeof config !== 'object' || !config.packs || typeof config.packs !== 'object') {
    throw new Error('Expected a configuration object with packs: ' + path);
  }

  const packs = Array.isArray(config.packs)
    ? config.packs.map(pattern => ({ pattern }))
    : Object.entries(config.packs).map(([id, pattern]) => ({ id, pattern }));

  if (!packs.every(pack => typeof pack.pattern === 'string') || !packs.length) {
    throw new Error('packs must contain paths or glob strings: ' + path);
  }

  if (config.plugins !== undefined && !Array.isArray(config.plugins)) {
    throw new Error('plugins must be an array: ' + path);
  }

  const profile = selectedProfile ?? config.defaultProfile ?? 'default';
  const override: Profile | undefined = config.profiles && Object.hasOwn(config.profiles, profile)
    ? config.profiles[profile]
    : undefined;

  if ((!override && profile !== 'default') || (config.defaultProfile !== undefined && typeof config.defaultProfile !== 'string')) {
    throw new Error('Unknown profile: ' + profile);
  }

  if (override !== undefined && (!override || typeof override !== 'object' || Array.isArray(override))) {
    throw new Error('Invalid profile: ' + profile);
  }

  const concurrency = override?.concurrency ?? config.concurrency ?? Math.min(availableParallelism(), 4);

  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 0xffff_ffff) {
    throw new Error('concurrency must be a positive integer');
  }

  const output = override?.outDir ?? config.outDir ?? 'dist';

  if (typeof output !== 'string') {
    throw new Error('outDir must be a project-relative directory: ' + path);
  }

  const scripts = { ...config.scripts, ...override?.scripts };
  const generatedImports = scripts.generatedImports;

  if (generatedImports !== undefined && (generatedImports === null || typeof generatedImports !== 'object'
    || Array.isArray(generatedImports) || Object.entries(generatedImports).some(([name, id]) => !name || typeof id !== 'string' || !id))) {
    throw new Error('scripts.generatedImports must map import names to artifact IDs: ' + path);
  }

  if ((scripts.minify !== undefined && typeof scripts.minify !== 'boolean')
    || (scripts.sourcemap !== undefined && typeof scripts.sourcemap !== 'boolean')
    || (scripts.tsconfig !== undefined && typeof scripts.tsconfig !== 'string')
    || (scripts.rolldown?.plugins !== undefined && !Array.isArray(scripts.rolldown.plugins))) {
    throw new Error('Invalid script options: ' + path);
  }

  const source = override?.manifestPath ?? config.manifestPath;
  const manifestPaths = source === undefined ? [] : typeof source === 'string' ? [source] : source;

  if (!Array.isArray(manifestPaths) || (source !== undefined && !manifestPaths.length)
    || manifestPaths.some(file => typeof file !== 'string' || !file.trim() || isAbsolute(file))) {
    throw new Error('manifestPath must name project-relative manifest files');
  }

  return {
    path, root: dirname(path), profile, concurrency, output, packs, scripts, plugins: config.plugins ?? [],
    manifestPaths, pretty: override?.pretty ?? config.pretty,
    artwork: override?.artwork ?? config.artwork,
  };
}

async function discoverConfig(): Promise<string> {
  const matches: string[] = [];

  for (const name of candidateNames) {
    const file = resolve(name);

    try {
      if ((await stat(file)).isFile()) {
        matches.push(file);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
    }
  }

  if (matches.length !== 1) {
    throw new Error(matches.length ? 'Multiple configs found. Select one with --config.' : 'No config file found.');
  }

  return matches[0];
}

export async function loadPlugin(entry: ResolvedConfig['plugins'][number], config: ResolvedConfig,
  track?: (file: string) => void): Promise<PluginApplication> {
  if (!entry || typeof entry !== 'object') {
    throw new Error('Expected a Builder plugin or plugin module descriptor');
  }

  if (('module' in entry || 'plugin' in entry) && 'when' in entry) {
    throw new Error('Plugin eligibility is defined by the plugin. Use packs to select specific pack IDs.');
  }

  let application: PluginApplication;

  if ('module' in entry) {
    if (typeof entry.module !== 'string' || entry.module.startsWith('node:')) {
      throw new Error('Invalid Builder plugin module');
    }

    const { module } = entry;
    const filename = module.startsWith('.') || isAbsolute(module)
      ? resolve(config.root, module)
      : createRequire(config.path).resolve(module);

    track?.(filename);
    const exported: BuildPlugin | ((options?: unknown) => BuildPlugin | Promise<BuildPlugin>) = (await import(pathToFileURL(filename).href)).default;
    const plugin = typeof exported === 'function' ? await exported(entry.options) : exported;

    application = { plugin, packs: entry.packs, include: entry.include };
  } else {
    application = 'plugin' in entry ? entry : { plugin: entry };
  }

  if (!application.plugin || !application.plugin.name || typeof application.plugin.setup !== 'function') {
    throw new Error('Expected a Builder plugin with name and setup');
  }

  if (application.packs !== undefined && (!Array.isArray(application.packs) || !application.packs.every(pack => typeof pack === 'string'))) {
    throw new Error('Invalid pack scope for plugin ' + application.plugin.name);
  }

  return application;
}

export function trackConfigInputs(cache: boolean, observe?: ObserveFiles) {
  const files = new Map<string, string | undefined>();
  const modules = new Set<string>();

  function track(file: string) {
    if (!files.has(file)) {
      let contents: string | undefined;

      if (cache) {
        try {
          contents = digest(readFileSync(file));
        } catch {
          // A configuration input that cannot be fingerprinted prevents reuse.
        }
      }

      files.set(file, contents);
      observe?.([file]);
    }

    modules.add(pathToFileURL(file).href);
  }

  const hooks = registerHooks({
    load(url, context, next) {
      // Node strips workspace TypeScript itself. Installed ESM plugins share the same source contract.
      if (context.format === 'module-typescript' && modules.has(url) && url.includes('/node_modules/')) {
        const source = stripTypeScriptTypes(readFileSync(fileURLToPath(url), 'utf8'));

        return { format: 'module', source, shortCircuit: true };
      }

      return next(url, context);
    },
    resolve(specifier, context, next) {
      const resolved = next(specifier, context);

      if (resolved.url.startsWith('file:')
        && (modules.has(specifier) || (context.parentURL && modules.has(context.parentURL)))) {
        modules.add(resolved.url);
        track(fileURLToPath(resolved.url));
      }

      return resolved;
    },
  });

  return {
    track,
    cacheKey() {
      if (cache && [...files.values()].every(value => value !== undefined)) {
        return digest(JSON.stringify([...files.entries()].sort()));
      }

      return undefined;
    },
    [Symbol.dispose]: () => hooks.deregister(),
  };
}
