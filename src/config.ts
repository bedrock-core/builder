import { readFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createRequire, registerHooks, stripTypeScriptTypes } from 'node:module';
import { availableParallelism } from 'node:os';
import { dirname, extname, isAbsolute, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { digest } from './cache.ts';
import type { ObserveFiles } from './cache.ts';
import { readDefinition } from './definition.ts';
import type { BuildPlugin, Profile, ScriptOptions } from './index.ts';

export interface ResolvedConfig {
  path: string;
  root: string;
  profile: string;
  concurrency: number;
  packs: { id: string; input: string; output: string; manifest?: string }[];
  protectedInputs: readonly string[];
  packScripts: ReadonlyMap<string, ScriptOptions>;
  pretty: Profile['pretty'];
  plugins: NonNullable<Profile['plugins']>;
}

const extensions = ['.mts', '.ts', '.mjs', '.js', '.cts', '.cjs'];
const candidateNames = ['config', 'pack.config'].flatMap(name => extensions.map(extension => name + extension));

export async function resolveConfig(configPath?: string, selectedProfile?: string, track?: (file: string) => void): Promise<ResolvedConfig> {
  const path = configPath ? resolve(configPath) : await discoverConfig();

  if (!extensions.includes(extname(path))) {
    throw new Error('Expected a JavaScript or TypeScript configuration: ' + path);
  }

  track?.(path);
  const config = await readDefinition(pathToFileURL(path).href, path);

  if (!config || typeof config !== 'object' || !config.profiles || typeof config.profiles !== 'object' || Array.isArray(config.profiles)) {
    throw new Error('Expected a configuration object with profiles: ' + path);
  }

  if (Object.keys(config).some(key => key !== 'profiles' && key !== 'defaultProfile')) {
    throw new Error('Configure packs with input and output and list plugins inside each profile: ' + path);
  }

  const profile = selectedProfile ?? config.defaultProfile ?? 'default';

  if (typeof profile !== 'string' || !Object.hasOwn(config.profiles, profile)) {
    throw new Error('Unknown profile: ' + profile);
  }

  const settings = config.profiles[profile];

  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
    throw new Error('Invalid profile: ' + profile);
  }

  if ('deploy' in settings) {
    throw new Error('Set output on each pack in profile ' + profile);
  }

  if ('manifestPath' in settings || 'artwork' in settings || 'outDir' in settings) {
    throw new Error('Set manifest on each pack and configure additional output paths on their plugins in profile ' + profile);
  }

  if ('scripts' in settings) {
    throw new Error('Set scripts on each pack in profile ' + profile);
  }

  if (!settings.packs || typeof settings.packs !== 'object' || Array.isArray(settings.packs) || !Object.keys(settings.packs).length) {
    throw new Error('Profile ' + profile + ' must declare at least one named pack');
  }

  const root = dirname(path);
  const packScripts = new Map<string, ScriptOptions>();
  const packs = Object.entries(settings.packs).map(([id, pack]) => {
    if (!pack || typeof pack !== 'object' || !validPath(pack.input) || !validPath(pack.output)) {
      throw new Error('Pack ' + id + ' in profile ' + profile + ' requires input and output directories');
    }

    const manifest = validPath(pack.manifest) ? pack.manifest.replace(/^\.[/\\]/, '') : undefined;

    if (pack.manifest !== undefined && (!manifest || manifest === '.' || manifest === '..' || /[\\/:]/.test(manifest))) {
      throw new Error('Pack ' + id + ' in profile ' + profile + ' must select a manifest filename at its input root');
    }

    if (pack.scripts !== undefined) {
      validateScriptOptions(pack.scripts, 'pack ' + id + ' in profile ' + profile);
      packScripts.set(id, pack.scripts);
    }

    return { id, input: pack.input.replaceAll(sep, '/'), output: resolve(root, pack.output), manifest };
  });
  const protectedInputs = [...new Set(Object.values(config.profiles)
    .flatMap(profile => Object.values(profile?.packs ?? {}))
    .filter(pack => validPath(pack?.input))
    .map(pack => resolve(root, pack.input)))];

  if (settings.plugins !== undefined && !Array.isArray(settings.plugins)) {
    throw new Error('plugins must be an array in profile ' + profile);
  }

  for (const plugin of settings.plugins ?? []) {
    if (!plugin || typeof plugin !== 'object' || 'module' in plugin) {
      throw new Error('Import each plugin and list the plugin instance in profile ' + profile);
    }

    if ('plugin' in plugin || 'packs' in plugin || 'include' in plugin) {
      throw new Error('List the plugin directly in the profile. Plugin eligibility is defined by the plugin.');
    }

    validatePlugin(plugin);
  }

  const concurrency = settings.concurrency ?? Math.min(availableParallelism(), 4);

  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 0xffff_ffff) {
    throw new Error('concurrency must be a positive integer');
  }

  return {
    path, root, profile, concurrency, packs, protectedInputs, packScripts, plugins: settings.plugins ?? [], pretty: settings.pretty,
  };
}

function validateScriptOptions(scripts: ScriptOptions, location: string): void {
  if (!scripts || typeof scripts !== 'object' || Array.isArray(scripts)) {
    throw new Error('Invalid script options for ' + location);
  }

  const generatedImports = scripts.generatedImports;

  if (generatedImports !== undefined && (generatedImports === null || typeof generatedImports !== 'object'
    || Array.isArray(generatedImports) || Object.entries(generatedImports).some(([name, id]) => !name || typeof id !== 'string' || !id))) {
    throw new Error('scripts.generatedImports must map import names to artifact IDs for ' + location);
  }

  if ((scripts.minify !== undefined && typeof scripts.minify !== 'boolean')
    || (scripts.sourcemap !== undefined && typeof scripts.sourcemap !== 'boolean')
    || (scripts.tsconfig !== undefined && !validPath(scripts.tsconfig))
    || (scripts.rolldown !== undefined && (!scripts.rolldown || typeof scripts.rolldown !== 'object'
      || Array.isArray(scripts.rolldown) || (scripts.rolldown.plugins !== undefined && !Array.isArray(scripts.rolldown.plugins))))) {
    throw new Error('Invalid script options for ' + location);
  }
}

function validPath(value: unknown): value is string {
  return typeof value === 'string' && Boolean(value.trim()) && !value.includes('\0');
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

function validatePlugin(plugin: BuildPlugin): void {
  if (!plugin || typeof plugin.name !== 'string' || !plugin.name || typeof plugin.setup !== 'function') {
    throw new Error('Expected a Builder plugin with name and setup');
  }
}

export async function loadRequirement(module: string, config: ResolvedConfig,
  track: (file: string) => void, resolveFrom?: string): Promise<BuildPlugin> {
  if (typeof module !== 'string' || module.startsWith('node:')) {
    throw new Error('Invalid Builder plugin module');
  }

  const base = resolveFrom === undefined ? config.path : fileURLToPath(resolveFrom);
  const filename = module.startsWith('.') || isAbsolute(module)
    ? resolve(dirname(base), module)
    : createRequire(base).resolve(module);

  track(filename);
  const exported: BuildPlugin | (() => BuildPlugin | Promise<BuildPlugin>) = (await import(pathToFileURL(filename).href)).default;
  const plugin = typeof exported === 'function' ? await exported() : exported;

  validatePlugin(plugin);

  return plugin;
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
