import { native } from '../native.ts';
import { isManifestVersion, type JsonObject } from './index.ts';

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** Return the native JavaScript path for an authored script entry. */
export function scriptOutputEntry(entry: string): string {
  return entry.replace(/\.(?:ts|tsx|mts|cts)$/, '.js');
}

/** Produce runtime script paths while retaining addon metadata. */
export function scriptOutputManifest(manifest: JsonObject): JsonObject {
  return JSON.parse(native.projectManifest(JSON.stringify(manifest), false, true)) as JsonObject;
}

/** Check the addon fields that supplement a native authored pack manifest. */
export function validateAddonFields(id: string, manifest: JsonObject): void {
  const validNamespace = (value: unknown): value is string =>
    typeof value === 'string' && /^[a-z0-9_]+$/.test(value) && value !== 'minecraft';

  if (manifest.namespace !== undefined && !validNamespace(manifest.namespace)) {
    throw new Error(`Pack ${id} namespace must use lowercase a-z, 0-9 and underscores; minecraft is reserved`);
  }

  const dependencyIds = (field: 'dependencies' | 'optionalDependencies'): string[] => {
    const values = manifest[field];

    if (values === undefined) {
      return [];
    }

    if (!Array.isArray(values)) {
      throw new Error(`Pack ${id} ${field} must list native dependency objects`);
    }

    return values.flatMap((value, index) => {
      if (!record(value) || !isManifestVersion(value.version)
        || (typeof value.uuid === 'string') === (typeof value.module_name === 'string')
        || (value.uuid !== undefined && (typeof value.uuid !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value.uuid)))
        || (value.module_name !== undefined && (typeof value.module_name !== 'string' || !value.module_name.trim()))
        || (value.optional !== undefined && (typeof value.module_name !== 'string' || typeof value.optional !== 'boolean'))
        || value.pack !== undefined || value.module !== undefined) {
        throw new Error(`Pack ${id} ${field}[${index}] is invalid; must be a native UUID/version or module_name/version dependency object`);
      }

      if (value.namespace === undefined) {
        return [];
      }

      if (!validNamespace(value.namespace) || typeof value.uuid !== 'string' || value.module_name !== undefined) {
        throw new Error(`Pack ${id} ${field}[${index}] addon namespace needs a native pack UUID/version`);
      }

      return [value.namespace];
    });
  };

  const required = dependencyIds('dependencies');
  const optional = dependencyIds('optionalDependencies');

  if (manifest.namespace === undefined && (required.length || manifest.optionalDependencies !== undefined)) {
    throw new Error(`Pack ${id} addon metadata needs an explicit manifest namespace`);
  }

  if (required.includes(String(manifest.namespace)) || optional.includes(String(manifest.namespace))) {
    throw new Error(`Pack ${id} cannot depend on its own addon namespace`);
  }

  if (required.some(namespace => optional.includes(namespace))) {
    throw new Error(`Pack ${id} has an addon dependency that is both required and optional`);
  }
}

/** Remove authoring metadata while retaining the native UUID/version requirements. */
export function nativeManifest(input: JsonObject): JsonObject {
  return JSON.parse(native.projectManifest(JSON.stringify(input), true, false)) as JsonObject;
}
