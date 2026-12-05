import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { MetadataSource } from './inputs/metadata.ts';

export interface TypeRelease {
  schemaVersion: string;
  schemaCommit: string;
  schemaIntegrity: string;
  samplesTag: string;
  samplesSha256: string;
}

export const root = fileURLToPath(new URL('../', import.meta.url));
export const releasesFile = path.join(root, 'releases.json');
export const archiveCache = path.join(root, '.bedrock-core/cache/schema-types');
export const reportsRoot = path.join(root, '.bedrock-core/releases');
export const releaseTag = /^v(1\.\d+\.\d+)\.(\d+)(-preview)?$/;

export function sdkVersionForTag(tag: string): string {
  const release = releaseTag.exec(tag);

  if (!release) {
    throw new Error('Invalid Mojang release tag: ' + tag);
  }

  return release[1] + (release[3] ? '-beta.' + release[2] : '');
}

export function compareVersions(left: string, right: string): number {
  return left.localeCompare(right, 'en', { numeric: true });
}

export async function readReleases(): Promise<Record<string, TypeRelease>> {
  const releases = JSON.parse(await readFile(releasesFile, 'utf8')) as Record<string, TypeRelease>;

  for (const [version, release] of Object.entries(releases)) {
    validateRelease(version, release);
  }

  return releases;
}

export function validateRelease(version: string, release: TypeRelease): void {
  const { samplesTag } = release;

  if (
    !releaseTag.test(samplesTag) || sdkVersionForTag(samplesTag) !== release.schemaVersion
    || (version !== samplesTag.slice(3) && !(version === '26.50.5' && samplesTag === 'v1.26.50.4'))
    || !/^[a-f0-9]{40}$/.test(release.schemaCommit)
    || !/^sha512-[a-zA-Z0-9+/]{86}==$/.test(release.schemaIntegrity)
    || !/^[a-f0-9]{64}$/.test(release.samplesSha256)
  ) {
    throw new Error('Invalid or mixed-track Bedrock schema sources for ' + version);
  }
}

export function metadataSource(release: TypeRelease): MetadataSource {
  const tag = release.samplesTag;

  return {
    url: `https://github.com/Mojang/bedrock-samples/releases/download/${tag}/bedrock-samples-${tag}-full.zip`,
    sha256: release.samplesSha256,
    componentVersion: release.schemaVersion.split('-')[0],
  };
}
