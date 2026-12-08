import type { Plugin as RolldownPlugin, RolldownMagicString, TransformResult, rolldown } from 'rolldown';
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
  /** Persist derived data identified by a complete plugin content key. */
  reuse<T>(name: string, key: unknown, compute: (watchFile: (path: string) => Promise<void>) => T | Promise<T>): Promise<T>;
  consume(files: readonly string[]): void;
}

export interface ModuleEvaluationOptions {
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

export interface FileJobOptions {
  requires?: readonly string[];
  imports?: readonly string[];
  /** Import the exact outputs declared by producers under these prefixes. */
  importPrefixes?: readonly string[];
  produces?: readonly string[];
  producesPrefixes?: readonly string[];
  /** Independent rules can opt in to running alongside other ready jobs. */
  parallel?: boolean;
}

/** Match a resolved pack using its manifest metadata and files. */
export type PackCondition = (pack: PackInfo) => boolean;

export interface PackSelection {
  when?: PackCondition;
}

export interface CompilerPackSelection extends PackSelection {
  /** Also register in contexts for direct manifest dependencies and dependents of selected owners. */
  includeLinked?: boolean;
}

export interface FileRule extends PackSelection {
  /** Include manifest sources as read-only inputs for pack-wide producers. */
  readManifests?: boolean;
  include: Pattern;
  /** Transform all matching files in one call, with the first file as the anchor. */
  batch?: boolean;
  schedule?: FileJobOptions | ((pack: PackInfo) => FileJobOptions);
  /** Version and option key for a deterministic transform using observed inputs. */
  cache?: string;
  projectRelative?: boolean;
  requirePackInputs?: boolean;
  exclude?: Pattern;
  /** Claim and replace regular JSON at the rule's generated destinations. */
  replaceJson?: boolean;
  /** A successful transform claims its source file by default. */
  consume?: boolean;
  transform(file: FileRef, context: FileContext): Artifact[] | undefined | Promise<Artifact[] | undefined>;
}

export interface ModuleContext {
  readonly pack: PackInfo;
  readonly profile: string;
  /** Stage a secondary file for publication in an existing pack. */
  emit(artifact: FileArtifact): void;
  readJson(path: string): Promise<JsonValue>;
  watchFile(path: string): Promise<void>;
}

export interface ModuleRule extends CompilerPackSelection {
  /** Match paths relative to a library directory, including linked workspace packages. */
  root?: string;
  include: Pattern;
  exclude?: Pattern;
  projectRelative?: boolean;
  target?: 'runtime' | 'build-time';
  /** Version and option key for a deterministic transform using observed inputs. */
  cache?: string;
  transform(code: string, file: FileRef, context: ModuleContext): TransformResult | Promise<TransformResult>;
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

export interface PluginApi {
  /** JavaScript AST and source editing from Builder's Rolldown version. */
  readonly javascript: {
    parseSync: typeof parseSync;
    Visitor: typeof Visitor;
    RolldownMagicString: typeof RolldownMagicString;
  };
  /** Parse authored JSON, including comments and JSON5 syntax. Does not read or observe a file. */
  parseJson(source: string | Buffer, path: string): unknown;
  readonly root: string;
  readonly output: string;
  /** Compile a separate module graph using Builder's Rolldown version. */
  readonly bundle: typeof rolldown;
  readonly packs: readonly PackInfo[];
  /** Owners matching the plugin and its config entry. Direct links are available through packs. */
  readonly selectedPacks: readonly PackInfo[];
  module(rule: ModuleRule): void;
  file(rule: FileRule): void;
  /** Finish pack outputs after file rules and before runtime entries are compiled. */
  finalize(run: (context: PackOutputContext & { readonly pack: PackInfo }) => void | Promise<void>, selection?: PackSelection): void;
  /** Publish additional files in a directory relative to outDir, alongside the packs. */
  outputDirectory(directory: string, produce: (context: BuildOutputContext) => readonly BuildOutputFile[] | Promise<readonly BuildOutputFile[]>): void;
  /** Check each selected pack after staging and before publication. */
  validate(run: (context: StagedPackContext) => void | Promise<void>, selection?: PackSelection): void;
  /** Check relationships across the selected staged packs. */
  validatePackSet(run: (context: StagedPackSetContext) => void | Promise<void>, selection?: PackSelection): void;
  rolldown(plugin: RolldownPlugin, options?: CompilerPackSelection & { target?: 'runtime' | 'build-time' }): void;
  /** Observe inputs read during setup for watch mode. */
  observe(paths: readonly string[]): void;
}

export interface BuildPlugin extends PackSelection {
  /** Required integrations inherit the owner selection. Explicit config entries control their own selection. */
  requires?: readonly ('i18n' | ({ name: string; module: string } & CompilerPackSelection))[];
  name: string;
  setup(api: PluginApi): void | Promise<void>;
}

export interface PluginScope {
  /** Limit the plugin to these configured pack IDs. Its own eligibility condition still applies. */
  packs?: readonly string[];
  include?: Pattern;
}

export interface PluginApplication extends PluginScope {
  plugin: BuildPlugin;
}

export interface PluginModule extends PluginScope {
  module: string;
  options?: unknown;
}

export interface ScriptOptions {
  tsconfig?: string;
  generatedImports?: Readonly<Record<string, string>>;
  minify?: boolean;
  sourcemap?: boolean;
  /** Additional project-wide hooks for Bedrock runtime compilation. */
  rolldown?: { plugins?: readonly RolldownPlugin[] };
}

export interface ArtworkRouting {
  owner?: string;
  resourcePack?: string;
}

export interface Profile {
  concurrency?: number;
  outDir?: string;
  artwork?: ArtworkRouting;
  manifestPath?: string | readonly string[];
  pretty?: JsonFormatting | false;
  scripts?: ScriptOptions;
}

export interface JsonFormatting {
  indent?: 'space' | 'tab';
  size?: number;
}

export interface ProjectConfig extends Profile {
  /** Explicit pack IDs or relative paths/globs that discover directories with manifests. */
  packs: Record<string, string> | readonly string[];
  defaultProfile?: string;
  profiles?: Record<string, Profile>;
  plugins?: readonly (BuildPlugin | PluginApplication | PluginModule)[];
}

export function defineConfig(config: ProjectConfig): ProjectConfig {
  return config;
}

export function definePlugin(plugin: BuildPlugin): BuildPlugin {
  return plugin;
}

export function apply(plugin: BuildPlugin, scope: PluginScope): PluginApplication {
  return { plugin, ...scope };
}
