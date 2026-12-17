import { Localizations } from './languages.ts';
import { isDeepStrictEqual } from 'node:util';
import { readFileSync } from 'node:fs';
import { glob, readFile, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { rolldown } from 'rolldown';
import { generatePacks } from './output-hooks.ts';
import { packIcons } from './artwork.ts';
import { BuildCache, digest } from './cache.ts';
import type { InputTrace, ObserveFiles } from './cache.ts';
import { Compiler, javascript, sourceKey } from './compiler.ts';
import type { JsonArtifactModule } from './compiler.ts';
import type { ScopedHook } from './compiler.ts';
import { resolveConfig, trackConfigInputs } from './config.ts';
import { Lifecycle, selectedPacks } from './lifecycle.ts';
import { entries, list, ordered, parallel, packRules, priority, scriptHooks } from './hooks.ts';
import type { ResolvedConfig } from './config.ts';
import type { Artifact, FileArtifact, FileContext, FileRef, JsonFormatting, PackOutputContext, PackInfo, StagedPackContext, StagedPackSetContext, BuildOutputContext, BuildOutputFile, VirtualModule, HookOrder } from './index.ts';
import { jsonExtension, jsonOutputPath, parseJson } from './json.ts';
import { isManifestSource, jsonManifestNames } from './manifest/paths.ts';
import { prepareJobs } from './jobs.ts';
import type { FileJob, RegisteredRule } from './jobs.ts';
import { validateManifest } from './manifest/index.ts';
import { packRelative, resolvePacks } from './pack-manifests.ts';
import { selectPlugins, withLinkedPacks } from './plugin-packs.ts';
import { ModuleTransforms } from './module-transforms.ts';
import type { ModuleEmission, RegisteredModuleRule } from './module-transforms.ts';
import { native } from './native.ts';
import type { ArtifactClaim, GeneratedFile, Pack, PublicationTarget, SourceCopy } from './native.ts';

const packageFile = new URL(import.meta.url.endsWith('.ts') ? '../package.json' : '../../package.json', import.meta.url);
const { version: builderVersion } = JSON.parse(readFileSync(packageFile, 'utf8')) as { version: string };

export interface BuildOptions {
  config?: string;
  profile?: string;
  cache?: boolean;
}

export interface BuildHost {
  observe?: ObserveFiles;
  output?: (path: string) => void;
  publication?: (paths: readonly string[]) => void;
  beforeCommit?: () => Promise<boolean>;
}

export class SupersededBuild extends Error {}

function outputPath(path: string): string {
  if (typeof path !== 'string' || path.split('/').some(part => !part || part === '.' || part === '..' || /[\\:\0]/.test(part))) {
    throw new Error('Expected a portable relative output path: ' + path);
  }

  return path;
}

function includesDirectory(parent: string, directory: string) {
  const path = relative(parent, directory);

  return path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path);
}

function patterns(value: string | readonly string[]): readonly string[] {
  const values = typeof value === 'string' ? [value] : value;

  if (!Array.isArray(values) || !values.length || values.some(pattern => typeof pattern !== 'string' || !pattern)) {
    throw new Error('Expected non-empty include glob patterns');
  }

  return values;
}

function freezeSnapshot(value: unknown): void {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);

    for (const child of Object.values(value)) {
      freezeSnapshot(child);
    }
  }
}

async function prepareProject(lifecycle: Lifecycle, options: BuildOptions, inputs: ReturnType<typeof trackConfigInputs>, host?: BuildHost) {
  const config = await resolveConfig(options.config, options.profile, inputs.track);

  const { packs, manifestInputs, manifestSources } = await resolvePacks(config, host?.observe);
  const manifestInput = (file: FileRef) => isManifestSource(file.path) || manifestSources.has(sourceKey(file.absolutePath));

  host?.observe?.(manifestInputs);
  const byId = new Map(packs.map(pack => [pack.id, pack]));
  const packOutputs = new Map(config.packs.map(({ id, output }) => [id, output]));

  for (const output of packOutputs.values()) {
    host?.output?.(output);
  }

  const rules: RegisteredRule[] = [];
  const hooks: ScopedHook[] = [];
  const moduleRules: RegisteredModuleRule[] = [];
  const validators: { order?: HookOrder; name: string; pack: PackInfo; run: (context: StagedPackContext) => void | Promise<void> }[] = [];
  const packSetValidators: { name: string; order?: HookOrder; packs: readonly PackInfo[]; run: (context: StagedPackSetContext) => void | Promise<void> }[] = [];
  const finalizers: { order?: HookOrder; name: string; pack: PackInfo; handler: (context: PackOutputContext & { pack: PackInfo }) => void | Promise<void> }[] = [];
  const extraOutputs = new Map<string, { label: string; produce: (context: BuildOutputContext) => readonly BuildOutputFile[] | Promise<readonly BuildOutputFile[]> }>();

  freezeSnapshot(packs);
  const applications = selectPlugins(config, packs);

  lifecycle.concurrency = config.concurrency;
  const declarations = await lifecycle.resolve(applications, {
    root: config.root, profile: config.profile, packs: Object.freeze([...packs]), javascript, parseJson, bundle: rolldown,
    observe: paths => host?.observe?.(paths), info: message => console.error(message),
  });
  let sequence = 0;

  for (const { plugin, owners, api } of declarations) {
    rules.push(...packRules(plugin, owners));
    lifecycle.register(plugin, owners, api);

    for (const hook of entries(plugin.finalize, 'finalize')) {
      for (const pack of selectedPacks(owners, hook, plugin.name)) {
        finalizers.push({ name: plugin.name, pack, order: hook.order, handler: context => hook.handler.call(context, context) });
      }
    }

    for (const hook of entries(plugin.validatePack, 'validatePack')) {
      for (const pack of selectedPacks(owners, hook, plugin.name)) {
        validators.push({ name: plugin.name, pack, order: hook.order, run: context => hook.handler.call(context, context) });
      }
    }

    for (const hook of entries(plugin.validatePackSet, 'validatePackSet')) {
      const selected = selectedPacks(owners, hook, plugin.name);

      if (selected.length) {
        packSetValidators.push({ name: plugin.name, packs: selected, order: hook.order, run: context => hook.handler.call(context, context) });
      }
    }

    for (const { directory: path, produce } of list(plugin.outputDirectory)) {
      if (typeof path !== 'string' || !path.trim() || path.includes('\0') || typeof produce !== 'function') {
        throw new Error('Invalid output directory from ' + plugin.name);
      }

      const directory = resolve(config.root, path);

      if ([...extraOutputs.keys()].some(path => includesDirectory(path, directory) || includesDirectory(directory, path))) {
        throw new Error('Conflicting output directory from ' + plugin.name + ': ' + directory);
      }

      extraOutputs.set(directory, { label: path, produce });
      host?.output?.(directory);
    }

    for (const { key, hook } of scriptHooks(plugin)) {
      const { target = 'runtime', kind, ...filter } = hook.filter ?? {};
      const selected = selectedPacks(hook.includeLinked ? withLinkedPacks(owners, packs) : owners,
        { filter: { kind }, when: hook.when }, plugin.name).map(pack => pack.id);
      const options = { order: hook.order ?? undefined, filter: Object.keys(filter).length ? filter : undefined };

      if (key === 'transform') {
        moduleRules.push({ index: sequence++, name: plugin.name + ':' + moduleRules.length, packs: selected,
          target, hook: { ...options, handler: hook.handler, cache: hook.cache } });
      } else {
        hooks.push({ index: sequence++, plugin: { name: plugin.name + ':' + key, [key]: { ...options, handler: hook.handler } },
          packs: selected, target });
      }
    }

    for (const hook of list(plugin.rolldown)) {
      const { target = 'runtime', kind } = hook.filter ?? {};

      if (!hook.plugin?.name || !['runtime', 'build-time'].includes(target)
        || (hook.filter !== undefined && (!hook.filter || typeof hook.filter !== 'object' || Array.isArray(hook.filter)))
        || (hook.includeLinked !== undefined && typeof hook.includeLinked !== 'boolean')
        || Object.keys(hook.filter ?? {}).some(key => !['kind', 'target'].includes(key))) {
        throw new Error('Invalid Rolldown hook from ' + plugin.name);
      }

      const selected = selectedPacks(hook.includeLinked ? withLinkedPacks(owners, packs) : owners,
        { filter: { kind }, when: hook.when }, plugin.name);

      if (selected.length) {
        hooks.push({ index: sequence++, plugin: hook.plugin, packs: selected.map(pack => pack.id), target });
      }
    }
  }

  for (const pack of packs) {
    const transforms = lifecycle.transforms.filter(hook => hook.pack === pack);

    if (transforms.length) {
      const entries = new Set(pack.entries.map(entry => entry.source));

      for (const file of pack.files) {
        if (entries.has(file.path) || manifestInput(file)) {
          for (const hook of transforms) {
            hook.paths.delete(file.path);
          }
        }
      }
    }
  }

  ordered(finalizers);
  ordered(validators);
  ordered(packSetValidators);

  for (const { project, name } of rules) {
    if (!project) {
      continue;
    }

    const packRoots = packs.map(pack => pack.root);
    const exclusions = [...project.exclude];

    for await (const path of glob([...project.include], { cwd: config.root, exclude: exclusions })) {
      const file = resolve(config.root, path);

      if (!(await stat(file)).isFile()) {
        continue;
      }

      if (!packRoots.some((root) => {
        const name = relative(root, file);

        return name && name !== '..' && !name.startsWith('../') && !name.startsWith('..\\') && !/^[a-z]:/i.test(name);
      })) {
        throw new Error(name + ' sources must be inside configured packs: ' + path);
      }
    }
  }

  rules.sort((left, right) => priority(left) - priority(right));
  const schedule = prepareJobs(config, packs, rules, (pack, rule) => matchedFiles(config, pack, rule, manifestInput),
    (pack, target) => (target === 'runtime' && Boolean(config.packScripts.get(pack.id)?.rolldown?.plugins?.length))
      || hooks.some(hook => hook.target === target && (hook.packs?.includes(pack.id) ?? true))
      || moduleRules.some(entry => entry.target === target && entry.hook.cache === undefined
        && (entry.packs?.includes(pack.id) ?? true)), finalizers.length > 0);

  return { config, packs, applications, byId, configKey: inputs.cacheKey(), manifestInputs, manifestInput, hooks, moduleRules, finalizers, validators, packSetValidators, extraOutputs, schedule, packOutputs };
}

function matchedFiles(config: ResolvedConfig, pack: Pack, { rule, select }: RegisteredRule, manifestInput: (file: FileRef) => boolean) {
  const files = pack.files.filter(file => rule.readManifests || !manifestInput(file));

  if (!rule.projectRelative) {
    return select(files).slice();
  }

  const matches = new Set(select(files.map(file => ({
    ...file, path: packRelative(config.root, file.absolutePath),
  }))).map(file => file.absolutePath));

  return files.filter(file => matches.has(file.absolutePath));
}

export async function plan(options: BuildOptions = {}) {
  await using lifecycle = new Lifecycle();
  using inputs = trackConfigInputs(false);
  const { config, packs, applications, hooks, moduleRules, manifestInputs, schedule, validators, packSetValidators, finalizers, packOutputs } = await prepareProject(lifecycle, options, inputs);
  const describe = ({ name, order }: { name: string; order?: HookOrder }) => ({ plugin: name, order: order ?? null });

  return {
    config: config.path,
    profile: config.profile,
    plugins: applications.map(({ index, plugin, owners }) => ({
      index, name: plugin.name, requires: plugin.requires, packs: owners.map(pack => pack.id),
    })),
    manifestInputs,
    hooks: {
      configResolved: lifecycle.resolutions.map(describe),
      buildStart: ordered(lifecycle.starts).map(describe),
      buildEnd: ordered(lifecycle.ends).map(describe),
      validatePackSet: packSetValidators.map(hook => ({ ...describe(hook), packs: hook.packs.map(pack => pack.id) })),
      closeBuilder: ordered(lifecycle.cleanups).map(describe),
    },
    graph: schedule.report,
    packs: packs.map(pack => ({
      id: pack.id,
      input: pack.root,
      output: packOutputs.get(pack.id)!,
      kind: pack.kind,
      moduleTypes: pack.moduleTypes,
      uuid: pack.uuid,
      dependencies: pack.dependencies,
      runtimeExternals: pack.externals,
      entries: pack.entries,
      transformFile: ordered(lifecycle.transforms.filter(hook => hook.pack === pack && hook.paths.size))
        .map(hook => ({ ...describe(hook), files: [...hook.paths] })),
      generatePack: ordered(lifecycle.generators.filter(hook => hook.pack === pack)).map(describe),
      writePack: ordered(lifecycle.writers.filter(hook => hook.pack === pack)).map(describe),
      fileRules: schedule.fileJobs.filter(job => job.pack === pack)
        .map(job => ({ plugin: job.rule.name, order: job.rule.rule.order, files: job.files.map(file => file.path) })),
      moduleRules: moduleRules.filter(entry => entry.packs?.includes(pack.id) ?? true).map(entry => ({
        name: entry.name, target: entry.target, filter: entry.hook.filter, order: entry.hook.order ?? null,
      })),
      finalizers: finalizers.filter(entry => entry.pack === pack).map(entry => entry.name),
      validation: validators.filter(entry => entry.pack === pack).map(entry => entry.name),
      compilerHooks: hooks.filter(hook => hook.packs?.includes(pack.id) ?? true).map(hook => ({
        name: hook.plugin.name, target: hook.target,
      })),
    })),
  };
}

function jsonText(value: unknown, pretty: JsonFormatting | false = false): string {
  const tab = pretty && pretty.indent === 'tab';
  const size = pretty ? Math.max(1, Math.trunc(pretty.size ?? (tab ? 1 : 2))) : 0;
  const indent = pretty ? (tab ? '\t' : ' ').repeat(size) : undefined;

  return JSON.stringify(value, null, indent) + (pretty ? '\n' : '');
}

const typeScript = /\.(?:[cm]?ts|tsx)$/i;

export async function build(options: BuildOptions = {}, host?: BuildHost) {
  await using lifecycle = new Lifecycle();
  using configInputs = trackConfigInputs(options.cache !== false, host?.observe);
  const { config, packs, byId, configKey, hooks, moduleRules, finalizers, validators, packSetValidators, extraOutputs, schedule, manifestInput, packOutputs } = await prepareProject(lifecycle, options, configInputs, host);
  const overlay = new Map<string, string>();
  const transformed = new Map<string, string>();
  const artifacts = new Map<string, JsonArtifactModule>();
  const artifactOwners = new Map<string, string>();
  const rulePositions = new Map(schedule.fileJobs.map(job => [job.id, job.ruleIndex]));
  const ledger = new native.ArtifactLedger();
  const generated = new Map<string, GeneratedFile & { replace: boolean; id?: string; category?: string }>();
  const fingerprints = new Map<string, { pack: string; path: string; patterns: readonly string[]; pretty?: JsonFormatting | false }>();
  const virtual = new Map(packs.map(pack => [pack.id, new Map<string, VirtualModule>()]));
  const cache = new BuildCache(config.root, options.cache !== false, (kind, key) => {
    switch (kind) {
      case 'overlay': return overlay.get(key);
      case 'artifact': return artifacts.get(key);

      case 'module': {
        const separator = key.indexOf(':');

        return virtual.get(key.slice(0, separator))?.get(key.slice(separator + 1));
      }
    }
  }, host?.observe ?? (() => {}));
  const moduleTransforms = new ModuleTransforms(config.profile, configKey, moduleRules, cache, overlay);
  const compiler = new Compiler(config.root, packs, config.packScripts, hooks, overlay, artifacts, cache, moduleTransforms, virtual);
  const localizations = new Localizations();
  const moduleClaims = new Map<string, FileArtifact[]>();
  const compilations: { id: string; status: 'executed' | 'cached' }[] = [];
  const consumed = new Map(packs.map(pack => [
    pack.id, new Set(['manifest.json', ...pack.entries.map(entry => entry.source)]),
  ]));
  const sources = new Map(packs.flatMap(pack => pack.files.map(file => [sourceKey(file.absolutePath), { pack, file }] as const)));
  const consumedByRules = new Set<string>();
  const excludedOutputs = new Set<string>();
  let copied = 0;

  function consume(files: readonly string[]) {
    for (const source of files) {
      const input = sources.get(sourceKey(source));

      if (input) {
        consumed.get(input.pack.id)!.add(input.file.path);
      }
    }
  }

  type Output = { artifact: Artifact; replace?: boolean };

  function packOutput(artifact: FileArtifact): string {
    return artifact.pack + '/' + jsonOutputPath(artifact.path.replace(/^\.\//, ''));
  }

  function emit(job: string, outputs: readonly Output[], exposeImports = true) {
    const claims: ArtifactClaim[] = [];

    for (const { artifact, replace = false } of outputs) {
      if (artifact.kind === 'intermediate') {
        claims.push({ kind: 'artifact', key: artifact.id, replace: false });
        continue;
      }

      if (artifact.kind === 'declaration') {
        if (!/^[\w-]+(?:\/[\w-]+)*\.d\.(?:ts|mts)$/.test(artifact.path)) {
          throw new Error('Invalid generated declaration path: ' + artifact.path);
        }

        claims.push({ kind: 'file', key: '.bedrock-core/generated/' + artifact.path, replace: false });
        continue;
      }

      if (!byId.has(artifact.pack)) {
        throw new Error(job + ' emitted an artifact for unknown pack ' + artifact.pack);
      }

      if (artifact.kind === 'lang') {
        continue;
      }

      if (artifact.kind === 'module') {
        if (!/^virtual:.+/.test(artifact.id)) {
          throw new Error(job + ' emitted an invalid virtual module ' + artifact.id);
        }

        for (const id of [artifact.id, ...artifact.imports ?? []]) {
          if (id !== artifact.id && !/^(?:@[\w.-]+\/)?[\w.-]+(?:\/[\w.-]+)*$/.test(id)) {
            throw new Error(job + ' emitted an invalid module import ' + id);
          }

          claims.push({ kind: 'module', key: artifact.pack + ':' + id, replace: false });
        }

        continue;
      }

      claims.push({ kind: 'file', key: packOutput(artifact), replace });

      if (artifact.kind === 'json' && artifact.id !== undefined) {
        claims.push({ kind: 'artifact', key: artifact.id, replace, destination: packOutput(artifact) });
      }
    }

    ledger.reserve(job, claims);

    for (const claim of claims) {
      if (claim.kind === 'artifact') {
        artifactOwners.set(claim.key, job);
      }
    }

    let updated = false;

    for (const { artifact, replace = false } of outputs) {
      if (artifact.kind === 'intermediate') {
        artifacts.set(artifact.id, { code: JSON.stringify(artifact.value) });
        updated = true;
        continue;
      }

      if (artifact.kind === 'declaration') {
        const outputPath = '.bedrock-core/generated/' + artifact.path;

        generated.set(outputPath.toLowerCase(), { outputPath, contents: Buffer.from(artifact.content), replace: false });
        continue;
      }

      if (artifact.kind === 'lang') {
        localizations.add(artifact);
        continue;
      }

      if (artifact.kind === 'module') {
        const modules = virtual.get(artifact.pack)!;

        for (const id of [artifact.id, ...artifact.imports ?? []]) {
          modules.set(id, artifact);
        }

        updated = true;
        continue;
      }

      const outputPath = packOutput(artifact);
      const value = artifact.kind === 'json' ? jsonText(artifact.value, artifact.pretty) : artifact.content;
      const contents = typeof value === 'string' ? Buffer.from(value) : Buffer.from(value);
      const id = artifact.kind === 'json' ? artifact.id : undefined;

      generated.set(outputPath.toLowerCase(), {
        outputPath, contents, replace, id, category: artifact.kind === 'json' ? artifact.category : undefined,
      });

      if (artifact.kind === 'json' && artifact.fingerprint !== undefined) {
        fingerprints.set(outputPath.toLowerCase(), {
          pack: artifact.pack, path: outputPath, patterns: patterns(artifact.fingerprint), pretty: artifact.pretty,
        });
      }

      if (artifact.kind === 'json' && exposeImports) {
        const path = join(byId.get(artifact.pack)!.root, jsonOutputPath(artifact.path));
        const key = sourceKey(path);
        const code = String(value);

        if (id !== undefined) {
          artifacts.set(id, { path, code });
          updated = true;
        }

        if (overlay.get(key) !== code) {
          overlay.set(key, code);
          updated = true;
        }
      }
    }

    if (updated) {
      compiler.updateOverlay();
    }
  }

  function emitModules(emissions: readonly ModuleEmission[]) {
    for (const { owner, artifacts } of [...emissions].sort((a, b) => a.owner.localeCompare(b.owner))) {
      const previous = moduleClaims.get(owner);

      if (previous) {
        if (!isDeepStrictEqual(artifacts, previous)) {
          throw new Error(owner + ' emitted different files from the same module across compilations');
        }

        continue;
      }

      emit(owner, artifacts.map(artifact => ({ artifact })), false);
      moduleClaims.set(owner, artifacts);
    }
  }

  async function manifests(job: string) {
    const icons = await packIcons(packs);
    const outputs: Output[] = icons.map(artifact => ({ artifact, replace: true }));

    for (const pack of packs) {
      const manifestCode = JSON.stringify(pack.manifest);

      for (const name of jsonManifestNames) {
        if (name === 'manifest.json' || pack.files.some(file => file.path === name)) {
          overlay.set(sourceKey(join(pack.root, name)), manifestCode);
        }
      }

      const manifest = validateManifest(pack.id, JSON.parse(native.projectManifest(manifestCode, true, true)));
      const metadata = manifest.metadata ??= {};
      const tools = metadata.generated_with ??= {};
      const versions = tools.bedrock_core ??= [];

      if (!versions.includes(builderVersion)) {
        versions.push(builderVersion);
      }

      outputs.push({
        artifact: {
          pack: pack.id, path: 'manifest.json', kind: 'text',
          content: jsonText(manifest, config.pretty),
        },
      });
    }

    emit(job, outputs);
  }

  async function transformSources() {
    if (!lifecycle.transforms.length) {
      return;
    }

    const pipeline = ordered(lifecycle.transforms);
    const tasks = packs.flatMap((pack) => {
      const hooks = pipeline.filter(hook => hook.pack === pack);

      return pack.files.filter(file => hooks.some(hook => hook.paths.has(file.path))).map(file => ({ pack, file, hooks }));
    });

    await parallel(tasks, config.concurrency, async ({ pack, file, hooks }) => {
      let content = await readFile(file.absolutePath, 'utf8');
      let changed = false;

      for (const hook of hooks) {
        if (hook.paths.has(file.path)) {
          const result = await hook.run({ ...hook.api, pack, file }, content);

          if (result != null) {
            if (typeof result !== 'string') {
              throw new Error('transformFile must return text for ' + file.path);
            }

            changed = true;
            content = result;
          }
        }
      }

      if (changed) {
        transformed.set(file.absolutePath, content);
        const json = jsonExtension.test(file.path);
        const key = sourceKey(json ? jsonOutputPath(file.absolutePath) : file.absolutePath);

        overlay.set(key, json ? native.normalizeJson(Buffer.from(content), file.path) : content);
      }
    });
  }

  async function files(job: FileJob) {
    const { pack, rule: { rule } } = job;
    const claimed = consumed.get(pack.id)!;

    const input = (path: string) => {
      const existing = sources.get(sourceKey(join(pack.root, path)));

      if (!existing || existing.pack !== pack) {
        throw new Error('Unknown file in ' + pack.id + ': ' + path);
      }

      return existing.file;
    };

    const reports: typeof compilations = [];
    const jobFiles = job.files.filter(file => !claimed.has(file.path) || (rule.readManifests && manifestInput(file)));
    const scope = [config.profile, config.pretty, pack.id, pack.root, pack.kind, pack.uuid, pack.namespace, pack.dependencies];
    const batchFiles = jobFiles.map(file => file.path);
    const importedArtifacts = new Set([...(job.requires ?? []), ...(job.imports ?? [])].filter(id => artifacts.has(id)));

    if (job.importPrefixes?.length) {
      for (const id of artifacts.keys()) {
        if (job.importPrefixes.some(prefix => id.startsWith(prefix))) {
          importedArtifacts.add(id);
        }
      }
    }

    const position = (id: string) => rulePositions.get(artifactOwners.get(id)!) ?? -1;
    const imported = [...importedArtifacts].sort((a, b) => position(a) - position(b) || (a < b ? -1 : a > b ? 1 : 0));

    const cached = await cache.run(
      ['file-rule', job.id, rule.cache, configKey, scope, batchFiles, imported, transformed.size ? jobFiles.map(source => transformed.get(source.absolutePath)) : undefined],
      rule.cache !== undefined && configKey !== undefined,
      async (trace) => {
        const claims = new Set<string>();
        const emissions: ModuleEmission[] = [];

        await Promise.all(jobFiles.map(source => trace.file(source.absolutePath)));

        function createContext(trace: InputTrace, claims: Set<string>, emissions: ModuleEmission[]): FileContext {
          const capture = (received: ModuleEmission[]) => emissions.push(...received);

          return {
            pack, files: jobFiles, importedArtifacts: imported, profile: config.profile, pretty: config.pretty,
            consume(files) {
              for (const path of files) {
                claims.add(path);
              }
            },
            async readText(file) {
              const { absolutePath } = input(file.path);

              await trace.file(absolutePath);

              const value = transformed.get(absolutePath);

              trace.value('overlay', sourceKey(jsonOutputPath(absolutePath)), overlay.get(sourceKey(jsonOutputPath(absolutePath))));

              return value ?? await readFile(absolutePath, 'utf8');
            },
            async readJson(file) {
              const known = sources.get(sourceKey(file.absolutePath));

              if (!known || known.file.path !== file.path) {
                throw new Error('Unknown pack file: ' + file.absolutePath);
              }

              const path = known.file.absolutePath;
              const key = sourceKey(jsonOutputPath(path));
              const staged = overlay.get(key);

              trace.value('overlay', key, staged);
              await trace.file(path);

              return parseJson(staged ?? await readFile(path), path);
            },
            watchFile: path => trace.file(resolve(pack.root, path)),
            async reuse(name, key, compute) {
              const result = await cache.run(['plugin-result', job.id, configKey, scope, name, key, imported], configKey !== undefined, async (derived) => {
                const sources = new Set<string>();
                const outputs: ModuleEmission[] = [];
                const context = createContext(derived, sources, outputs);
                const value = await compute(context.watchFile, context);

                await Promise.all([...sources].map(path => derived.file(resolve(config.root, path))));

                return { value, sources: [...sources], outputs };
              });

              result.value.sources.forEach(path => claims.add(path));
              capture(result.value.outputs);

              trace.merge(result.trace);
              reports.push({ id: name, status: result.status });

              return result.value.value;
            },
            readArtifact(id: string, { optional = false }: { optional?: boolean } = {}) {
              if (!job.requires?.includes(id) && !job.imports?.includes(id)
                && !job.importPrefixes?.some(prefix => id.startsWith(prefix))) {
                throw new Error(job.id + ' reads undeclared artifact ' + id);
              }

              if (!optional) {
                ledger.require(job.id, [id]);
              }

              const artifact = artifacts.get(id);

              trace.value('artifact', id, artifact);

              return artifact && JSON.parse(artifact.code);
            },
            evaluate: (file, options) => compiler.evaluate(pack, input(file.path), options?.export, trace, capture),
            evaluateModule: (file, options) => compiler.evaluateModule(pack, input(file.path), options, trace, capture),
          };
        }

        const context = createContext(trace, claims, emissions);
        const returned = await rule.handler.call(context, pack) ?? [];

        await Promise.all([...claims].map(path => trace.file(resolve(config.root, path))));

        return { returned, consumed: [...claims], emissions };
      },
    );

    reports.push({ id: job.id, status: cached.status });
    const { returned, consumed: claimedInputs, emissions } = cached.value;
    const outputs = returned.map(artifact => ({
      artifact,
      replace: artifact.kind === 'json' && artifact.replaceSource === true && jsonExtension.test(artifact.path),
    }));

    for (const { artifact } of outputs) {
      if ((artifact.kind === 'intermediate' || artifact.kind === 'json') && artifact.id !== undefined
        && !job.produces?.includes(artifact.id) && !job.producesPrefixes?.some(prefix => artifact.id!.startsWith(prefix))) {
        throw new Error(job.id + ' emitted undeclared artifact ' + artifact.id);
      }
    }

    return () => {
      emitModules(emissions);
      emit(job.id, outputs);

      for (const file of claimedInputs) {
        consumedByRules.add(file);
      }

      compilations.push(...reports);

      if (job.produces?.length) {
        ledger.verify(job.id, job.produces);
      }
    };
  }

  async function finalize() {
    const claims = new Set<string>();
    const authored = new Map(packs.map(pack => [pack.id, new Map(
      pack.files.filter(file => !manifestInput(file)).map(file => [jsonOutputPath(file.path), file]),
    )]));

    const document = (pack: string, path: string) => {
      if (!byId.has(pack) || !jsonExtension.test(path) || isManifestSource(path)) {
        throw new Error('Invalid pack output document: ' + pack + '/' + path);
      }

      const name = jsonOutputPath(path);
      const key = (pack + '/' + name).toLowerCase();

      return { name, key, file: authored.get(pack)?.get(name), output: generated.get(key) };
    };

    for (const [index, { name, pack, handler }] of finalizers.entries()) {
      const job = 'finalize:' + pack.id + ':' + name;
      const context: PackOutputContext & { readonly pack: PackInfo } = {
        pack, pretty: config.pretty,
        files(pack, include) {
          const prefix = pack + '/';
          const paths = new Set(authored.get(pack)?.keys());

          for (const { outputPath } of generated.values()) {
            if (outputPath.startsWith(prefix) && !isManifestSource(outputPath.slice(prefix.length))) {
              paths.add(outputPath.slice(prefix.length));
            }
          }

          return native.matchFiles([...paths].filter(path => !excludedOutputs.has((prefix + path).toLowerCase())), patterns(include));
        },
        async readJson(pack, path) {
          const { file, output } = document(pack, path);
          const source = output?.contents ?? (file && (transformed.get(file.absolutePath) ?? await readFile(file.absolutePath)));

          if (!source) {
            throw new Error('Unknown pack output: ' + pack + '/' + path);
          }

          return parseJson(source, pack + '/' + path);
        },
        replaceJson(pack, path, value) {
          const { name, key, file, output } = document(pack, path);

          if ((!file && !output) || claims.has(key)) {
            throw new Error('Invalid or overlapping pack output replacement: ' + pack + '/' + path);
          }

          claims.add(key);

          if (output) {
            const code = jsonText(value, config.pretty);

            output.contents = Buffer.from(code);
            const absolute = join(byId.get(pack)!.root, name);

            overlay.set(sourceKey(absolute), code);

            if (output.id) {
              artifacts.set(output.id, { path: absolute, code });
            }

            compiler.updateOverlay();
          } else {
            emit(job, [{ artifact: { kind: 'json', pack, path: name, value, pretty: config.pretty }, replace: true }]);
          }
        },
        excludeJson(pack, path) {
          const { key, file, output } = document(pack, path);

          if ((!file && !output) || claims.has(key)) {
            throw new Error('Invalid or overlapping pack output exclusion: ' + pack + '/' + path);
          }

          claims.add(key);
          excludedOutputs.add(key);
        },
        emit(artifact) { emit(job, [{ artifact }]); },
        async reuse(key, compute) {
          const result = await cache.run(['pack-finalizer', job, index, configKey, key], configKey !== undefined, async () => compute());

          compilations.push({ id: job, status: result.status });

          return result.value;
        },
      };

      await handler(context);
    }
  }

  async function publish() {
    for (const pack of packs) {
      const languageFiles = await localizations.files(pack, transformed);

      emit('languages:' + pack.id, [...languageFiles].map(([path, content]) => ({
        artifact: { kind: 'text', path, pack: pack.id, content }, replace: true,
      })));
    }

    consume([...consumedByRules]);
    const copies: SourceCopy[] = [];

    for (const pack of packs) {
      const claimed = consumed.get(pack.id)!;
      const scriptRoots = new Set(pack.entries.map(entry => dirname(entry.source).replaceAll('\\', '/')));

      for (const file of pack.files) {
        const outputPath = pack.id + '/' + jsonOutputPath(file.path);
        const scriptSource = typeScript.test(file.path) && [...scriptRoots].some(root => file.path.startsWith(root + '/'));

        if (scriptSource || claimed.has(file.path) || manifestInput(file)
          || excludedOutputs.has(outputPath.toLowerCase()) || generated.get(outputPath.toLowerCase())?.replace) {
          continue;
        }

        const content = transformed.get(file.absolutePath);

        if (content !== undefined) {
          const key = outputPath.toLowerCase();

          if (generated.has(key)) {
            throw new Error('Conflicting published file: ' + outputPath);
          }

          generated.set(key, { outputPath, contents: Buffer.from(content), replace: false });
        } else {
          copies.push({ outputPath, sourcePath: file.absolutePath });
        }
      }
    }

    for (const key of excludedOutputs) {
      generated.delete(key);
      fingerprints.delete(key);
    }

    await generatePacks(lifecycle, copies, generated, outputPath, key => fingerprints.delete(key));

    if (fingerprints.size) {
      const outputs = new Map([...copies, ...generated.values()].map(file => [file.outputPath, file]));

      for (const [key, spec] of fingerprints) {
        const entry = generated.get(key)!;
        const prefix = spec.pack + '/';
        const paths = [...outputs.keys()].filter(path => path.startsWith(prefix) && !fingerprints.has(path.toLowerCase()));
        const picked = native.matchFiles(paths.map(path => path.slice(prefix.length)), spec.patterns).sort();
        const files = await Promise.all(picked.map(async (path) => {
          const file = outputs.get(prefix + path)!;
          const content = 'contents' in file ? file.contents : await readFile(file.sourcePath);

          return { path, sha256: digest(jsonExtension.test(path) ? native.normalizeJson(content, path) : content) };
        }));
        const value = JSON.parse(entry.contents.toString());

        if (value === null || typeof value !== 'object' || Array.isArray(value)) {
          throw new Error('Output fingerprint requires a JSON object: ' + spec.path);
        }

        entry.contents = Buffer.from(jsonText({ ...value, files }, spec.pretty));
      }
    }

    const registry = '.bedrock-core/plugin-outputs/' + digest(config.profile);
    const registryPath = registry + '/directories.json';
    const readRegistry = () => readFile(join(config.root, registryPath), 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
        return '[]';
      }

      throw error;
    });
    const previousRegistry = await readRegistry();
    const previous: unknown = JSON.parse(previousRegistry);

    if (!Array.isArray(previous) || previous.some(path => typeof path !== 'string' || path.includes('\0') || !isAbsolute(path))) {
      throw new Error('Invalid Builder plugin output registry: ' + join(config.root, registryPath));
    }

    const destinationFor = (directory: string) => previous.find(path => includesDirectory(path, directory)) ?? directory;
    const stagingFor = (directory: string) => '.plugin-output/' + digest(sourceKey(directory));
    const outputs = await Promise.all([...extraOutputs].map(async ([directory, { label, produce }]) => {
      const reports: typeof compilations = [];
      const destination = destinationFor(directory);
      const suffix = relative(destination, directory).replaceAll(sep, '/');
      const staging = stagingFor(destination) + (suffix ? '/' + suffix : '');
      const files = await produce({
        async reuse(key, compute) {
          const result = await cache.run(['output-directory', configKey, directory, key], configKey !== undefined,
            async trace => compute((path, kind) => kind === 'path' ? trace.path(path) : trace.file(path)));

          reports.push({ id: 'output:' + label, status: result.status });

          return result.value;
        },
      });

      return {
        files: files.map(({ path, content }) => ({
          outputPath: staging + '/' + outputPath(path), contents: Buffer.from(content),
        })),
        reports,
      };
    }));

    compilations.push(...outputs.flatMap(result => result.reports));

    for (const file of outputs.flatMap(result => result.files)) {
      const key = file.outputPath.toLowerCase();

      if (generated.has(key)) {
        throw new Error('Conflicting published file: ' + file.outputPath);
      }

      generated.set(key, { ...file, replace: false });
    }

    const targets: PublicationTarget[] = packs.map(pack => ({ staged: pack.id, uuid: pack.uuid, directory: packOutputs.get(pack.id)! }));
    // Keep an owned ancestor when a producer moves its files further into that directory.
    const generatedDirectories = [...new Set([...extraOutputs.keys()].map(destinationFor))];
    const retired = previous.filter(path => !generatedDirectories.some(directory =>
      includesDirectory(directory, path) || includesDirectory(path, directory)));

    const publishRegistry = generatedDirectories.length > 0 || retired.length > 0;

    if (publishRegistry) {
      generated.set(registryPath, { outputPath: registryPath, contents: Buffer.from(JSON.stringify(generatedDirectories)), replace: false });
      targets.push({ staged: registry, directory: join(config.root, registry) });
    }

    targets.push(...generatedDirectories.map(directory => ({
      staged: stagingFor(directory), directory, profile: config.profile, previouslyPublished: previous.includes(directory),
    })));

    for (const directory of retired) {
      host?.output?.(directory);
      targets.push({ staged: stagingFor(directory), directory, profile: config.profile, clear: true });
    }

    const declarations = '.bedrock-core/generated';

    targets.push({
      staged: declarations,
      directory: join(config.root, declarations),
      clear: ![...generated.keys()].some(path => path.startsWith(declarations + '/')),
    });
    const snapshot = native.stagePublication(config.root, packs.map(pack => pack.root), config.protectedInputs, copies,
      [...generated.values()].map(({ outputPath, contents }) => ({ outputPath, contents })), targets, digest);

    try {
      snapshot.destinations.forEach(path => host?.output?.(path));

      if (validators.length || packSetValidators.length) {
        snapshot.seal();
      }

      await parallel(validators, config.concurrency, async ({ name, pack, run }, index) => {
        await run(Object.freeze({
          pack, directory: join(snapshot.directory, pack.id),
          observe: (paths: readonly string[]) => host?.observe?.(paths),
          async reuse<T>(key: unknown, compute: () => Promise<T>) {
            return (await cache.run(['staged-validation', name, pack.id, index, configKey, key], configKey !== undefined, compute)).value;
          },
        }));
      });

      await parallel(packSetValidators, config.concurrency, async ({ packs: selected, run }) => {
        await run(Object.freeze({ directory: snapshot.directory, packs: Object.freeze([...selected]) }));
      });

      snapshot.stageTargets();
      host?.publication?.(snapshot.workPaths);

      if (publishRegistry && await readRegistry() !== previousRegistry) {
        throw new Error('Plugin output directories changed during the build: ' + config.profile);
      }

      if (host?.beforeCommit && !await host.beforeCommit()) {
        throw new SupersededBuild();
      }

      snapshot.commit();
      copied = copies.length;
    } finally {
      snapshot.discard();
    }
  }

  async function execute() {
    await lifecycle.start();
    await transformSources();

    for (const batch of schedule.batches) {
      const results = await Promise.allSettled(batch.map(async (job) => {
        if (job.requires?.length) {
          ledger.require(job.id, job.requires);
        }

        switch (job.kind) {
          case 'manifest':
            await manifests(job.id);

            return;
          case 'files':
            return await files(job);
          case 'finalize':
            await finalize();

            return;

          case 'script': {
            const { pack, entry } = job;
            const output = packOutputs.get(pack.id)!;
            const { value: result, status } = await compiler.bundle(pack, entry, virtual.get(pack.id)!, output);

            return () => {
              consume(result.inputs.filter(path => typeScript.test(path)));
              compilations.push({ id: job.id, status });
              const outputs = result.files.map((file): Output => ({
                artifact: typeof file.content === 'string'
                  ? { pack: pack.id, path: file.path, kind: 'text', content: file.content }
                  : { pack: pack.id, path: file.path, kind: 'binary', content: file.content },
              }));

              emit(job.id, outputs);
              emitModules(result.emissions);
            };
          }

          case 'publish':

            return;
        }
      }));

      for (const result of results) {
        if (result.status === 'rejected') {
          throw result.reason;
        }
      }

      for (const result of results) {
        if (result.status === 'fulfilled') {
          result.value?.();
        }
      }
    }
  }

  try {
    await execute();
  } catch (error) {
    try {
      await lifecycle.end(error instanceof Error ? error : new Error(String(error)));
    } catch (observer) {
      throw new AggregateError([error, observer], String(error) + '\n' + String(observer), { cause: observer });
    }

    throw error;
  }

  await lifecycle.end();
  await publish();

  try {
    await parallel(ordered(lifecycle.writers), config.concurrency, ({ pack, run }) =>
      run(Object.freeze({ pack, directory: packOutputs.get(pack.id)! })));
  } catch (error) {
    throw new Error('Packs were published, but writePack failed: ' + String(error), { cause: error });
  }

  return {
    profile: config.profile, packs: packs.map(pack => pack.id),
    packOutputs: Object.fromEntries(packOutputs),
    files: copied + generated.size,
    compilations: [...compilations, ...compiler.compilations.sort((a, b) => a.id.localeCompare(b.id))],
    artifacts: [...generated.values()].map(({ outputPath, id, category }) => ({ path: outputPath, id, category })),
  };
}
