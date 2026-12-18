import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Plugin, TransformResult } from 'rolldown';
import { digest } from './cache.ts';
import type { BuildCache, InputTrace } from './cache.ts';
import type { FileArtifact, PackInfo, TransformOptions, TransformHandler } from './index.ts';
import { sourceKey } from './compiler.ts';
import { jsonOutputPath, parseJson } from './json.ts';

export interface RegisteredModuleRule {
  name: string;
  packs?: readonly string[];
  index: number;
  target: Target;
  hook: TransformOptions;
}

export interface ModuleEmission {
  owner: string;
  artifacts: FileArtifact[];
}

type TransformOutput = { result: TransformResult; emission: ModuleEmission; inputs: InputTrace };
type Target = 'runtime' | 'build-time';

export class ModuleTransforms {
  readonly #memo = new Map<string, Promise<TransformOutput>>();

  readonly #profile: string;
  readonly #configKey: string | undefined;
  readonly #registered: readonly RegisteredModuleRule[];
  readonly #cache: BuildCache;
  readonly #overlay: ReadonlyMap<string, string>;

  constructor(profile: string, configKey: string | undefined,
    registered: readonly RegisteredModuleRule[], cache: BuildCache, overlay: ReadonlyMap<string, string> = new Map()) {
    this.#profile = profile;
    this.#configKey = configKey;
    this.#registered = registered;
    this.#cache = cache;
    this.#overlay = overlay;
  }

  rules(pack: PackInfo, target: Target) {
    return this.#registered.filter(entry => entry.target === target && (entry.packs?.includes(pack.id) ?? true));
  }

  identity(pack: PackInfo, rules: readonly RegisteredModuleRule[]) {
    return rules.length ? [this.#profile, this.#configKey, pack.kind, pack.uuid, pack.dependencies, rules.map(entry => [entry.name, entry.hook.cache])] : undefined;
  }

  reusable(rules: readonly RegisteredModuleRule[]) {
    return !rules.length || (this.#configKey !== undefined && rules.every(entry => entry.hook.cache !== undefined));
  }

  plugins(pack: PackInfo, target: Target, rules: readonly RegisteredModuleRule[], trace: InputTrace, emitted: ModuleEmission[]): Plugin[] {
    const memo = this.#memo;
    const transform = this.#transform.bind(this);
    const canReuse = this.reusable.bind(this);

    return rules.map(registration => ({
      name: 'bedrock-core-builder:module:' + registration.name,
      transform: {
        order: registration.hook.order ?? undefined,
        filter: registration.hook.filter && { ...registration.hook.filter, moduleType: typeof registration.hook.filter.moduleType === 'string'
          ? [registration.hook.filter.moduleType]
          : registration.hook.filter.moduleType },
        async handler(code, id, options) {
          const owner = 'module:' + JSON.stringify([target, pack.id, registration.name, id]);
          const key = owner + ':' + digest(code);
          const reusable = canReuse([registration]);
          let work = reusable ? memo.get(key) : undefined;

          if (!work) {
            work = transform(registration, pack, owner, id, code, reusable, this, options);

            if (reusable) {
              memo.set(key, work);
            }
          }

          const { result, emission, inputs } = await work;

          trace.merge(inputs);

          if (emission.artifacts.length) {
            emitted.push(emission);
          }

          return result;
        },
      },
    }));
  }

  async #transform(registration: RegisteredModuleRule, pack: PackInfo, owner: string, absolutePath: string,
    code: string, reusable: boolean, receiver: ThisParameterType<TransformHandler>, options: Parameters<Extract<NonNullable<Plugin['transform']>, { handler: unknown }>['handler']>[2]): Promise<TransformOutput> {
    const inputs = this.#cache.trace(reusable);
    const overlay = this.#overlay;
    const artifacts: FileArtifact[] = [];
    const context: Parameters<TransformHandler>[2] = {
      ...options,
      pack, profile: this.#profile,
      emit(artifact) {
        if (!['json', 'text', 'binary'].includes(artifact.kind)) {
          throw new Error(owner + ' must emit a pack file');
        }

        artifacts.push(structuredClone(artifact));
      },
      async readJson(path) {
        const input = resolve(pack.root, path);

        const key = sourceKey(jsonOutputPath(input));
        const staged = overlay.get(key);

        inputs.value('overlay', key, staged);

        if (staged !== undefined) {
          return parseJson(staged, input);
        }

        await inputs.file(input);

        return parseJson(await readFile(input), input);
      },
      watchFile: path => inputs.file(resolve(pack.root, path)),
    };
    const result = await registration.hook.handler.call(receiver, code, absolutePath, context);

    return { result, emission: { owner, artifacts }, inputs };
  }
}
