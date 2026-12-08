import { createHash } from 'node:crypto';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { dirname, extname, isAbsolute, resolve } from 'node:path';
import { deserialize, serialize } from 'node:v8';
import { jsonExtension, parseJson } from './json.ts';
import { native } from './native.ts';
import type { BuildCacheStorage } from './native.ts';

export const cacheDirectory = '.bedrock-core-builder-cache';
export type ObserveFiles = (files: readonly string[]) => void;
export type ReadValue = (kind: 'overlay' | 'artifact' | 'module', key: string) => unknown;

type Input = { kind: 'file' | 'path' | 'overlay' | 'artifact' | 'module'; key: string; digest: string };
type Record<T> = { inputs: Input[]; value: T };

export const digest = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const valueDigest = (value: unknown) => digest(JSON.stringify([value === undefined, value]));
const inputKey = (kind: Input['kind'], key: string) => kind + ':' + key;

async function fingerprint(kind: 'file' | 'path', path: string): Promise<string> {
  try {
    const actual = await realpath(path);
    const info = await stat(actual);

    if (kind === 'file' && info.isDirectory()) {
      const entries = await readdir(actual, { withFileTypes: true });

      return valueDigest([actual, entries.map(entry => [entry.name, entry.isFile(), entry.isDirectory()]).sort()]);
    }

    if (!info.isFile() || kind === 'path') {
      return valueDigest([actual, info.isFile(), info.isDirectory()]);
    }

    return valueDigest([actual, digest(await readFile(actual))]);
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) {
      return 'missing';
    }

    throw error;
  }
}

export class InputTrace {
  readonly inputs = new Map<string, Input>();
  reusable: boolean;
  readonly #record: boolean;
  readonly #tsconfigs = new Set<string>();
  readonly #observe: ObserveFiles;

  constructor(observe: ObserveFiles, record: boolean) {
    this.#observe = observe;
    this.#record = record;
    this.reusable = record;
  }

  file(path: string) {
    return this.#visit('file', path);
  }

  path(path: string) {
    return this.#visit('path', path);
  }

  async tsconfig(path: string) {
    if (this.#tsconfigs.has(path)) {
      return;
    }

    this.#tsconfigs.add(path);
    await this.file(path);
    let text: string;

    try {
      text = await readFile(path, 'utf8');
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) {
        this.reusable = false;
      }

      return;
    }

    try {
      const config = parseJson<{ extends?: string | string[]; references?: { path: string }[] }>(text, path);
      const parents = typeof config.extends === 'string' ? [config.extends] : config.extends ?? [];
      const references = (config.references ?? []).map((reference: { path: string }) => reference.path);

      for (const parent of parents) {
        if (!parent.startsWith('.') && !isAbsolute(parent)) {
          // Package configurations can resolve through package metadata and exports.
          this.reusable = false;
          continue;
        }

        const file = resolve(dirname(path), parent);

        await this.tsconfig(file);

        if (!extname(file)) {
          await this.tsconfig(file + '.json');
        }
      }

      for (const reference of references) {
        const file = resolve(dirname(path), reference);

        await this.tsconfig(jsonExtension.test(file) ? file : resolve(file, 'tsconfig.json'));
      }
    } catch {
      this.reusable = false;
    }
  }

  value(kind: 'overlay' | 'artifact' | 'module', key: string, value: unknown) {
    if (this.#record) {
      this.#add({ kind, key, digest: valueDigest(value) });
    }
  }

  track(files: readonly string[]) {
    this.#observe(files);
  }

  merge(other: InputTrace) {
    other.inputs.forEach(input => this.#add(input));
    this.reusable &&= other.reusable;
  }

  restore(inputs: Input[]) {
    this.track(inputs.filter(input => input.kind === 'file' || input.kind === 'path').map(input => input.key));
    inputs.forEach(input => this.#add(input));
  }

  async #visit(kind: 'file' | 'path', key: string) {
    if (!isAbsolute(key)) {
      throw new Error('Expected an absolute input path: ' + key);
    }

    this.track([key]);

    if (!this.#record || this.inputs.has(inputKey(kind, key))) {
      return;
    }

    try {
      this.#add({ kind, key, digest: await fingerprint(kind, key) });
    } catch {
      // Unreadable observations cannot prove a result is reusable.
      this.reusable = false;
    }
  }

  #add(input: Input) {
    const key = inputKey(input.kind, input.key);
    const previous = this.inputs.get(key);

    if (previous && previous.digest !== input.digest) {
      this.reusable = false;
    }

    this.inputs.set(key, input);
  }
}

export class BuildCache {
  readonly #storage?: BuildCacheStorage;
  readonly #read: ReadValue;
  readonly #snapshots = new Map<string, Promise<string>>();
  readonly #observe: ObserveFiles;

  constructor(root: string, enabled: boolean, read: ReadValue, observe: ObserveFiles) {
    if (enabled) {
      try {
        this.#storage = new native.BuildCache(root);
      } catch {
        // A cache is optional even when the project storage is read-only.
      }
    }

    this.#read = read;
    this.#observe = observe;
  }

  trace(record: boolean) {
    return new InputTrace(this.#observe, record);
  }

  async run<T>(identity: unknown, enabled: boolean, compute: (trace: InputTrace) => Promise<T>) {
    const key = this.#storage && enabled ? valueDigest([2, process.versions.node, process.platform, identity]) : undefined;
    const trace = this.trace(key !== undefined);

    if (key) {
      const current = this.#load<T>(key);

      if (current && await this.#valid(current.inputs, true)) {
        trace.restore(current.inputs);

        return { value: current.value, trace, status: 'cached' } as const;
      }
    }

    const value = await compute(trace);

    if (key && trace.reusable && await this.#valid([...trace.inputs.values()], false)) {
      try {
        const payload = serialize({ inputs: [...trace.inputs.values()], value });

        this.#storage!.store(key, Buffer.concat([Buffer.from(digest(payload)), payload]));
      } catch {
        // Results can still be published when storage is unavailable.
      }
    }

    return { value, trace, status: 'executed' } as const;
  }

  #load<T>(key: string): Record<T> | undefined {
    try {
      const stored = this.#storage?.load(key);

      if (stored) {
        const payload = stored.subarray(64);

        if (stored.subarray(0, 64).toString() === digest(payload)) {
          return deserialize(payload) as Record<T>;
        }
      }
    } catch {
      // A damaged record is a cache miss.
    }

    return undefined;
  }

  async #valid(inputs: Input[], reuse: boolean) {
    try {
      const valid = await Promise.all(inputs.map(async (input) => {
        if (input.kind !== 'file' && input.kind !== 'path') {
          return valueDigest(this.#read(input.kind, input.key)) === input.digest;
        }

        const key = inputKey(input.kind, input.key);
        const saved = reuse ? this.#snapshots.get(key) : undefined;
        const current = saved ?? fingerprint(input.kind, input.key);

        if (reuse && !saved) {
          this.#snapshots.set(key, current);
        }

        return await current === input.digest;
      }));

      return valid.every(Boolean);
    } catch {
      return false;
    }
  }
}

export async function observeModuleAncestors(trace: InputTrace, file: string) {
  let directory = dirname(file);

  while (true) {
    await Promise.all([trace.file(resolve(directory, 'package.json')), trace.tsconfig(resolve(directory, 'tsconfig.json'))]);
    const parent = dirname(directory);

    if (parent === directory) {
      return;
    }

    directory = parent;
  }
}
