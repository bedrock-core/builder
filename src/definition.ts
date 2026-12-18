import { AsyncLocalStorage } from 'node:async_hooks';
import type { ProjectConfig } from './index.ts';

interface Registration {
  path: string;
  config?: ProjectConfig;
}

// The CLI and the project's import can resolve to separate copies of Builder.
const key = Symbol.for('@bedrock-core/builder/config');
const shared = globalThis as typeof globalThis & { [key]?: AsyncLocalStorage<Registration> };
const current = shared[key] ??= new AsyncLocalStorage<Registration>();

/** Register the project once while Builder evaluates its configuration module. */
export function defineConfig(config: ProjectConfig): void {
  const registration = current.getStore();

  if (!registration) {
    throw new Error('Call defineConfig inside a Builder configuration module');
  }

  if ('config' in registration) {
    throw new Error('Call defineConfig only once: ' + registration.path);
  }

  registration.config = config;
}

// Match Node's module cache, including simultaneous reads of the same configuration.
const definitions = new Map<string, Promise<ProjectConfig>>();

export function readDefinition(url: string, path: string): Promise<ProjectConfig> {
  const cached = definitions.get(url);

  if (cached) {
    return cached;
  }

  const registration: Registration = { path };
  const definition = current.run(registration, async () => {
    const namespace = await import(url);
    const commonJS = Object.hasOwn(namespace, 'module.exports');
    const exported = commonJS ? namespace['module.exports'] : namespace;

    if (!exported || typeof exported !== 'object' || Object.keys(exported).length) {
      throw new Error('Builder configs must have no exports. Import defineConfig from @bedrock-core/builder and call defineConfig({...}): ' + path);
    }

    if (!registration.config) {
      throw new Error('Import defineConfig from @bedrock-core/builder and call defineConfig({...}): ' + path);
    }

    return registration.config;
  });

  definitions.set(url, definition);

  return definition;
}
