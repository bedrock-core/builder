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
  reserve(job: string, claims: ArtifactClaim[]): void;
  require(job: string, artifacts: readonly string[]): void;
  verify(job: string, artifacts: readonly string[]): void;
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

export interface Native {
  ManifestChain: new (file: string, root?: string, physicalRoot?: string) => ManifestChain;
  parseManifestDocument(path: string, source: Buffer): ManifestDocument;
  FileMatcher: new (include: readonly string[], exclude?: readonly string[]) => FileMatcher;
  normalizeJson(bytes: Buffer, path: string): string;
  watchStamp(root: string, outputs: readonly string[]): string;
  BuildCache: new (root: string) => BuildCacheStorage;
  planJobs(jobs: string, concurrency: number): string;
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

export const native = createRequire(import.meta.url)('../native/builder.node') as Native;
