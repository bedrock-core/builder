import { createRequire } from 'node:module';
import type { FileRef, PackInfo } from './index.ts';

export interface PackInventory {
  id: string;
  root: string;
  files: readonly FileRef[];
}

export interface ScriptEntry {
  source: string;
  output: string;
}

export interface Pack extends PackInfo {
  readonly externals: readonly string[];
  readonly entries: readonly ScriptEntry[];
}

interface NativePackInput {
  id: string;
  input: string;
}

export interface SourceCopy {
  outputPath: string;
  sourcePath: string;
}

export interface GeneratedFile {
  outputPath: string;
  contents: Buffer;
}

export interface PublicationTarget {
  staged: string;
  uuid?: string;
  directory: string;
  clear?: boolean;
  profile?: string;
  previouslyPublished?: boolean;
}

export interface ArtifactClaim {
  kind: 'file' | 'artifact' | 'module';
  key: string;
  replace: boolean;
  destination?: string;
}

export interface ArtifactLedger {
  plan(jobs: string, concurrency: number): string;
  imports(job: string): string[];
  reserve(job: string, claims: ArtifactClaim[], exposeImports: boolean): void;
  checkInputs(job: string): void;
  checkRead(job: string, id: string, optional: boolean): void;
  verify(job: string): void;
}

interface StagedPublication {
  readonly directory: string;
  readonly destinations: readonly string[];
  readonly workPaths: readonly string[];
  seal(): void;
  stageTargets(): void;
  commit(): void;
  discard(): void;
}

export interface BuildCacheStorage {
  load(key: string): Buffer | undefined;
  store(key: string, value: Buffer): void;
}

export interface FileMatcher {
  matches(path: string): boolean;
}

declare const manifestDocument: unique symbol;

export interface ManifestDocument {
  readonly [manifestDocument]: true;
}

interface ManifestChain {
  readonly requested: string | null;
  open(): string;
  append(document: ManifestDocument): void;
  finish(): string;
}

interface NativePatterns {
  globs: string[];
  regex: string[];
  extra?: string[];
}

export interface DeclarationIndex {
  inputs(): { files: string[]; snapshots: Record<string, string>; missing: string[]; configs: string[] };
  find(from: string, imported: string): { id: number; file: string; line: number; column: number; argumentCount: number }[];
  evaluate(id: number, argument: number): string;
}

export interface Native {
  fingerprintInput(path: string, content: boolean): Promise<string>;
  indexDeclarations(options: {
    root: string;
    packRoot: string;
    entries: string[];
    tsconfig?: string;
    extensions: string[];
    transformed: Record<string, string>;
  }): Promise<DeclarationIndex>;
  HookRegistry: new (packs: {
    id: string; kind: string; paths: string[]; prefix: string; entries: number[]; manifests: number[];
  }[]) => {
    select(owners: string[], filter: {
      kind?: string; include?: NativePatterns; exclude?: NativePatterns;
      projectRelative: boolean; readManifests: boolean; packOnly: boolean;
    }): { pack: string; files: number[] }[];
  };
  hookOrder(orders: (string | null)[]): number[];
  ManifestChain: new (file: string, root?: string, physicalRoot?: string) => ManifestChain;
  parseManifestDocument(path: string, source: Buffer): ManifestDocument;
  FileMatcher: new (include: readonly string[], exclude?: readonly string[]) => FileMatcher;
  normalizeJson(bytes: Buffer, path: string): string;
  watchStamp(root: string, outputs: readonly string[]): string;
  BuildCache: new (root: string) => BuildCacheStorage;
  validatePlugins(profile: string, plugins: readonly {
    name: string;
    packs: readonly string[];
    before?: readonly string[];
    after?: readonly string[];
  }[]): void;
  ArtifactLedger: new () => ArtifactLedger;
  discover(root: string, inputs: readonly NativePackInput[]): string;
  resolvePacks(inventory: string, manifests: string): string;
  readManifests(files: readonly string[], root?: string): string;
  projectManifest(manifest: string, strip: boolean, rewrite: boolean): string;
  matchFiles(paths: readonly string[], include: readonly string[], scope?: readonly string[]): string[];
  stagePublication(root: string, sourceRoots: readonly string[], protectedInputs: readonly string[], copies: readonly SourceCopy[], generated: readonly GeneratedFile[], targets: readonly PublicationTarget[], lockKey: (path: string) => string): StagedPublication;
}

const binary = import.meta.url.endsWith('.ts') ? 'builder.node' : `${process.platform}-${process.arch}.node`;

export const native = createRequire(import.meta.url)('../native/' + binary) as Native;
