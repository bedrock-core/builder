import { readFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import type { Plugin, TransformResult } from 'rolldown';
import { digest } from './cache.ts';
import type { BuildCache, InputTrace } from './cache.ts';
import type { FileArtifact, ModuleRule, PackInfo } from './index.ts';
import { parseJson } from './json.ts';
import type { FileMatcher } from './native.ts';

export interface RegisteredModuleRule {
  name: string;
  packs?: readonly string[];
  files: FileMatcher;
  scope?: FileMatcher;
  rule: ModuleRule;
}

export interface ModuleEmission {
  owner: string;
  artifacts: FileArtifact[];
}

type TransformOutput = { result: TransformResult; emission: ModuleEmission; inputs: InputTrace };
type Target = NonNullable<ModuleRule['target']>;

export function moduleTarget(rule: ModuleRule): Target {
  return rule.target ?? 'runtime';
}

function relativeModule(root: string, id: string) {
  const name = relative(root, id).replaceAll('\\', '/');

  return name && !isAbsolute(name) && name !== '..' && !name.startsWith('../') ? name : undefined;
}

export class ModuleTransforms {
  readonly #memo = new Map<string, Promise<TransformOutput>>();

  readonly #root: string;
  readonly #profile: string;
  readonly #configKey: string | undefined;
  readonly #registered: readonly RegisteredModuleRule[];
  readonly #cache: BuildCache;

  constructor(root: string, profile: string, configKey: string | undefined,
    registered: readonly RegisteredModuleRule[], cache: BuildCache) {
    this.#root = root;
    this.#profile = profile;
    this.#configKey = configKey;
    this.#registered = registered;
    this.#cache = cache;
  }

  rules(pack: PackInfo, target: Target) {
    return this.#registered.filter(entry => moduleTarget(entry.rule) === target && (entry.packs?.includes(pack.id) ?? true));
  }

  identity(pack: PackInfo, rules: readonly RegisteredModuleRule[]) {
    return rules.length ? [this.#profile, this.#configKey, pack.kind, pack.uuid, pack.dependencies, rules.map(entry => [entry.name, entry.rule.cache])] : undefined;
  }

  reusable(rules: readonly RegisteredModuleRule[]) {
    return !rules.length || (this.#configKey !== undefined && rules.every(entry => entry.rule.cache !== undefined));
  }

  plugins(pack: PackInfo, target: Target, rules: readonly RegisteredModuleRule[], trace: InputTrace, emitted: ModuleEmission[]): Plugin[] {
    return rules.map(registration => ({
      name: 'bedrock-core-builder:module:' + registration.name,
      transform: async (code, id) => {
        if (!isAbsolute(id)) {
          return null;
        }

        const { rule } = registration;
        const path = relativeModule(rule.root ?? (rule.projectRelative ? this.#root : pack.root), id);
        const inside = registration.scope ? relativeModule(pack.root, id) : undefined;

        if (!path || !registration.files.matches(path) || (registration.scope && (!inside || !registration.scope.matches(inside)))) {
          return null;
        }

        const owner = 'module:' + JSON.stringify([target, pack.id, registration.name, path]);
        const key = owner + ':' + digest(code);
        const reusable = this.reusable([registration]);
        let work = reusable ? this.#memo.get(key) : undefined;

        if (!work) {
          work = this.#transform(registration, pack, owner, path, id, code, reusable);

          if (reusable) {
            this.#memo.set(key, work);
          }
        }

        const { result, emission, inputs } = await work;

        trace.merge(inputs);

        if (emission.artifacts.length) {
          emitted.push(emission);
        }

        return result;
      },
    }));
  }

  async #transform(registration: RegisteredModuleRule, pack: PackInfo, owner: string, path: string, absolutePath: string,
    code: string, reusable: boolean): Promise<TransformOutput> {
    const inputs = this.#cache.trace(reusable);
    const artifacts: FileArtifact[] = [];
    const result = await registration.rule.transform(code, { path, absolutePath }, {
      pack, profile: this.#profile,
      emit(artifact) {
        if (!['json', 'text', 'binary'].includes(artifact.kind)) {
          throw new Error(owner + ' must emit a pack file');
        }

        artifacts.push(structuredClone(artifact));
      },
      async readJson(path) {
        const input = resolve(pack.root, path);

        await inputs.file(input);

        return parseJson(await readFile(input), input);
      },
      watchFile: path => inputs.file(resolve(pack.root, path)),
    });

    return { result, emission: { owner, artifacts }, inputs };
  }
}
