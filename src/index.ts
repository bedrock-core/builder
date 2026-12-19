import type { ModuleType, Plugin as RolldownPlugin, RolldownMagicString, TransformResult, rolldown } from 'rolldown';
import type { parseSync, Visitor } from 'rolldown/utils';

export type { ESTree } from 'rolldown/utils';

export interface FileRef {
  readonly path: string;
  readonly absolutePath: string;
}

export interface PackInfo {
  readonly id: string;
  readonly root: string;
  readonly kind: 'behavior' | 'resource';
  /** Module types from the resolved manifest for the selected profile. */
  readonly moduleTypes: readonly string[];
  /** Resolved authoring manifest for the selected profile. */
  readonly manifest: Readonly<Record<string, JsonValue>>;
  readonly uuid: string;
  readonly dependencies: readonly string[];
  readonly namespace?: string;
  readonly files: readonly FileRef[];
  readonly display?: { name?: string; description?: string; authors?: readonly string[] };
  readonly displayKeys: readonly ('pack.name' | 'pack.description')[];
}

/** Match a resolved manifest with behavior data or a script entry. */
export function isBehaviorPack(pack: Pick<PackInfo, 'moduleTypes'>): boolean {
  return pack.moduleTypes.some(type => type === 'data' || type === 'script');
}

/** Match a resolved manifest with a resource module. */
export function isResourcePack(pack: Pick<PackInfo, 'moduleTypes'>): boolean {
  return pack.moduleTypes.includes('resources');
}

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
type Pattern = string | readonly string[];

export type FileArtifact = {
  /** A discovered pack ID and a portable path relative to that pack. */
  pack: string;
  path: string;
} & (
  | { kind: 'json'; value: JsonValue; id?: string; pretty?: JsonFormatting | false; category?: string;
    /** Update a source document that the rule read and is republishing. */
    replaceSource?: boolean;
    /** Add final content hashes for the matching pack files to the document?s files member. */
    fingerprint?: Pattern; }
    | { kind: 'text'; content: string }
    | { kind: 'binary'; content: Uint8Array }
);

export interface VirtualModule {
  kind: 'module';
  pack: string;
  id: `virtual:${string}`;
  code: string;
  /** Evaluate this module before each authored runtime entry of its pack. */
  readonly beforeEntry?: boolean;
  /** Bare import names available in this pack's runtime bundles. */
  imports?: readonly string[];
  moduleType?: 'js' | 'ts' | 'jsx' | 'tsx';
}

export interface LanguageArtifact {
  kind: 'lang';
  pack: string;
  locale: string;
  entries: Readonly<Record<string, string>>;
  /** Authored keys the producer has resolved and may replace. */
  replace?: readonly string[];
}

export interface DeclarationArtifact {
  kind: 'declaration';
  /** Output under .bedrock-core/generated in the build snapshot. */
  path: string;
  content: string;
}

export type Artifact = DeclarationArtifact | LanguageArtifact | FileArtifact | VirtualModule | { kind: 'intermediate'; id: string; value: JsonValue };

export interface EvaluatedModule {
  readonly digest: string;
  readonly imports: readonly string[];
  readonly external: boolean;
  readonly dynamic: boolean;
}

export interface ModuleEvaluation {
  value: unknown;
  inputs: readonly string[];
  modules?: Record<string, EvaluatedModule>;
}

export interface FindCallsOptions {
  /** Exact module specifier and exported name, before local aliasing. */
  readonly from: string;
  readonly imported: string;
  /** Defaults to the current pack. May also be a directly linked pack. */
  readonly pack?: PackInfo;
}

export interface ImportedCall {
  readonly file: FileRef;
  /** One-based source line and UTF-16 column. */
  readonly line: number;
  readonly column: number;
  readonly argumentCount: number;
  /** Read a zero-based argument as static JSON without running the script. */
  evaluateArgument(index: number): Promise<JsonValue>;
}

export interface FileContext {
  readonly files: readonly FileRef[];
  readonly pack: PackInfo;
  readonly profile: string;
  readonly pretty?: JsonFormatting | false;
  readText(file: FileRef): Promise<string>;
  /** Read a known pack source, including a staged replacement when present. */
  readJson(file: FileRef): Promise<JsonValue>;
  /** Observe a file or directory relative to the pack, or an absolute path. */
  watchFile(path: string): Promise<void>;
  readonly importedArtifacts: readonly string[];
  readArtifact(id: string): JsonValue;
  readArtifact(id: string, options: { optional: true }): JsonValue | undefined;
  evaluate(file: FileRef, options?: { export?: string }): Promise<JsonValue>;
  evaluateModule(file: FileRef, options?: ModuleEvaluationOptions): Promise<ModuleEvaluation>;
  /** Find imported calls in the static module graph rooted at the pack's script entries. */
  findCalls(options: FindCallsOptions): Promise<readonly ImportedCall[]>;
  /** Persist derived data identified by a complete plugin content key. */
  reuse<T>(name: string, key: unknown, compute: (watchFile: (path: string) => Promise<void>, context: FileContext) => T | Promise<T>): Promise<T>;
  /** Omit these absolute source paths from the copied output. */
  consume(files: readonly string[]): void;
}

export interface ModuleEvaluationOptions {
  /** Evaluate an authored module in a directly linked pack's context. */
  pack?: PackInfo;
  /** Supply build-time exports from the installed Minecraft API declarations. */
  minecraft?: boolean;
  /** Evaluate a generated entry using this source file as its anchor. */
  entryCode?: string;
  /** Substitute source text for selected absolute paths during this evaluation. */
  sourceOverrides?: Readonly<Record<string, string>>;
  /** Return fingerprints and edges for the resolved evaluation module graph. */
  moduleGraph?: boolean;
  aliases?: Record<string, string>;
  /** Use these resolved packages when the project does not provide its own. */
  fallbackModules?: Record<string, string>;
  generatedImports?: Readonly<Record<string, string>>;
  export?: string;
  inject?: Record<string, string | [string, string]>;
  tsconfig?: string;
}

export interface PackArtifacts {
  requires?: readonly string[];
  imports?: readonly string[];
  /** Collect matching IDs emitted by earlier producers, including dynamically named outputs. */
  importPrefixes?: readonly string[];
  produces?: readonly string[];
  producesPrefixes?: readonly string[];
}

/** Match a resolved pack using its manifest metadata and files. */
export type PackCondition = (pack: PackInfo) => boolean;

export interface PackSelection {
  filter?: PackFilter;
  when?: PackCondition;
}

export type HookOrder = 'pre' | 'post' | null;
export type HookPattern = string | RegExp | readonly (string | RegExp)[];

export interface PackFilter {
  kind?: PackInfo['kind'];
  /** Match pack-relative paths. Exclusions take precedence. */
  id?: HookPattern | { include?: HookPattern; exclude?: HookPattern };
}

export type BuildPackHandler = (this: FileContext, pack: PackInfo) => Artifact[] | void | Promise<Artifact[] | void>;

export interface BuildPackOptions extends PackSelection {
  /** Resolve ID globs relative to the project and check that all matches belong to packs. */
  projectRelative?: boolean;
  /** Also expose manifest sources as read-only evaluation anchors. */
  readManifests?: boolean;
  order?: HookOrder;
  artifacts?: PackArtifacts | ((pack: PackInfo) => PackArtifacts);
  cache?: string;
  handler: BuildPackHandler;
}

export type BuildPackHook = BuildPackHandler | BuildPackOptions;

export interface ModuleContext {
  readonly pack: PackInfo;
  readonly profile: string;
  /** Stage a secondary file for publication in an existing pack. */
  emit(artifact: FileArtifact): void;
  readJson(path: string): Promise<JsonValue>;
  watchFile(path: string): Promise<void>;
}

export interface PackOutputContext {
  readonly pretty?: JsonFormatting | false;
  files(pack: string, include: Pattern): readonly string[];
  readJson(pack: string, path: string): Promise<JsonValue>;
  replaceJson(pack: string, path: string, value: JsonValue): void;
  /** Keep a JSON input private after its data has been compiled. */
  excludeJson(pack: string, path: string): void;
  emit(artifact: FileArtifact | VirtualModule | DeclarationArtifact): void;
  /** Reuse work keyed by the exact input documents and compiler options. */
  reuse<T>(key: unknown, compute: () => T | Promise<T>): Promise<T>;
}

export interface StagedPackSetContext {
  readonly directory: string;
  readonly packs: readonly PackInfo[];
}

export interface StagedPackContext {
  readonly pack: PackInfo;
  /** Staged output directory for this pack. */
  readonly directory: string;
  observe(paths: readonly string[]): void;
  reuse<T>(key: unknown, compute: () => Promise<T>): Promise<T>;
}

export interface BuildOutputFile {
  /** Path relative to the registered output directory. */
  readonly path: string;
  readonly content: string | Uint8Array;
}

export interface BuildOutputContext {
  /** Reuse work identified by the producer's content key and observed inputs. */
  reuse<T>(key: unknown, compute: (watchInput: (path: string, kind?: 'file' | 'path') => Promise<void>) => T | Promise<T>): Promise<T>;
}

export interface PluginContext {
  readonly profile: string;
  info(message: string): void;
  observe(paths: readonly string[]): void;
  /** JavaScript AST and source editing from Builder's Rolldown version. */
  readonly javascript: {
    parseSync: typeof parseSync;
    Visitor: typeof Visitor;
    RolldownMagicString: typeof RolldownMagicString;
  };
  /** Parse authored JSON, including comments and JSON5 syntax. Does not read or observe a file. */
  parseJson(source: string | Buffer, path: string): unknown;
  readonly root: string;
  /** Compile a separate module graph using Builder's Rolldown version. */
  readonly bundle: typeof rolldown;
  readonly packs: readonly PackInfo[];
  /** Owners matching the plugin and its config entry. Direct links are available through packs. */
  readonly selectedPacks: readonly PackInfo[];
}

type AsyncResult<T> = T | Promise<T>;
type Hooks<T> = T | readonly T[];
type Hook<F, Options = object> = F | ({ order?: HookOrder; handler: F } & Options);
type Ordered<F, Options = object> = Hooks<Hook<F, Options>>;
type PackScope = { filter?: Pick<PackFilter, 'kind'>; when?: PackCondition };
type Stage<C> = (this: C, context: C) => AsyncResult<void>;
type PackStage<C> = Ordered<Stage<C>, PackScope>;
type ScriptHook = 'resolveId' | 'load' | 'transform';
type ScriptOptionsFor<K extends ScriptHook> = Extract<NonNullable<RolldownPlugin[K]>, { handler: unknown }>;
type ScriptFilter<K extends ScriptHook> = Omit<Exclude<NonNullable<ScriptOptionsFor<K>['filter']>, unknown[]>, 'moduleType'>
  & (K extends 'transform' ? { moduleType?: ModuleType | ModuleType[] } : object) & {
    kind?: PackInfo['kind'];
    target?: 'runtime' | 'build-time';
  };
type ScriptHandler<K extends ScriptHook> = ScriptOptionsFor<K>['handler'];
export type TransformHandler = (this: ThisParameterType<ScriptHandler<'transform'>>, code: string, id: string,
  context: ModuleContext & Parameters<ScriptHandler<'transform'>>[2]) => AsyncResult<TransformResult>;
export interface ScriptHookOptions<K extends ScriptHook> {
  order?: HookOrder;
  filter?: ScriptFilter<K>;
  includeLinked?: boolean;
  when?: PackCondition;
  handler: K extends 'transform' ? TransformHandler : ScriptHandler<K>;
}
export type TransformOptions = ScriptHookOptions<'transform'> & { cache?: string };

export interface TransformFileContext extends PluginContext {
  readonly pack: PackInfo;
  readonly file: FileRef;
}

export interface GeneratePackContext {
  readonly pack: PackInfo;
  readonly files: readonly string[];
  read(path: string): Promise<Uint8Array>;
  emit(path: string, content: string | Uint8Array): void;
  replace(path: string, content: string | Uint8Array): void;
  remove(path: string): void;
}

export interface PublishedPackContext {
  readonly pack: PackInfo;
  readonly directory: string;
}

export type FinalizeHook = Hook<Stage<PackOutputContext & { readonly pack: PackInfo }>, PackScope>;
export interface RolldownHook {
  plugin: RolldownPlugin;
  filter?: { kind?: PackInfo['kind']; target?: 'runtime' | 'build-time' };
  includeLinked?: boolean;
  when?: PackCondition;
}

export interface BuildHooks {
  buildStart?: Ordered<Stage<PluginContext>>;
  transformFile?: Ordered<(this: TransformFileContext, content: string, id: string) => AsyncResult<string | null | void>, PackSelection>;
  buildPack?: Hooks<BuildPackHook>;
  resolveId?: Hooks<ScriptHandler<'resolveId'> | ScriptHookOptions<'resolveId'>>;
  load?: Hooks<ScriptHandler<'load'> | ScriptHookOptions<'load'>>;
  transform?: Hooks<TransformHandler | TransformOptions>;
  rolldown?: Hooks<RolldownHook>;
  finalize?: Hooks<FinalizeHook>;
  buildEnd?: Ordered<(this: PluginContext, error?: Error) => AsyncResult<void>>;
  generatePack?: PackStage<GeneratePackContext>;
  validatePack?: PackStage<StagedPackContext>;
  validatePackSet?: PackStage<StagedPackSetContext>;
  writePack?: PackStage<PublishedPackContext>;
  closeBuilder?: Ordered<Stage<PluginContext>>;
  outputDirectory?: Hooks<{ directory: string; produce(context: BuildOutputContext): AsyncResult<readonly BuildOutputFile[]> }>;
}

export interface BuildPlugin extends PackSelection, BuildHooks {
  /** Return hooks that depend on the resolved project, scoped to this build. */
  configResolved?: Ordered<(this: PluginContext, context: PluginContext) => AsyncResult<BuildHooks | void>>;
  /** Required plugins must cover the same pack and occupy the specified position in the profile. */
  requires?: {
    before?: readonly string[];
    after?: readonly string[];
  };
  name: string;
}

export interface ScriptOptions {
  tsconfig?: string;
  generatedImports?: Readonly<Record<string, string>>;
  minify?: boolean;
  sourcemap?: boolean;
  /** Additional Rolldown hooks for this pack's Bedrock runtime compilation. */
  rolldown?: { plugins?: readonly RolldownPlugin[] };
}

export interface PackConfig {
  /** Source directory relative to the project. */
  input: string;
  /** Exact pack destination, absolute or relative to the project. */
  output: string;
  /** Alternate manifest filename at the root of this input pack. */
  manifest?: string;
  /** Compiler settings for this pack. */
  scripts?: ScriptOptions;
}

export interface Profile {
  packs: Readonly<Record<string, PackConfig>>;
  plugins?: readonly BuildPlugin[];
  concurrency?: number;
  pretty?: JsonFormatting | false;
}

export interface JsonFormatting {
  indent?: 'space' | 'tab';
  size?: number;
}

export interface ProjectConfig {
  defaultProfile?: string;
  profiles: Readonly<Record<string, Profile>>;
}

export { defineConfig } from './definition.ts';

export function definePlugin(plugin: BuildPlugin): BuildPlugin {
  return plugin;
}
