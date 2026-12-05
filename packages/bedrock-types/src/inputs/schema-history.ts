import { releaseTag, sdkVersionForTag } from '../releases.ts';

export interface SchemaManifest {
  name: string;
  version: string;
}

export interface SchemaTag {
  name: string;
  commit: { sha: string };
}

export const historyPageSize = 30;
const schemaPackage = '@minecraft/bedrock-schemas';

/** Use the newest matching commit on each release track, or a historical Git tag. */
export async function findSchemaCommits(
  versions: readonly string[],
  commits: (ref: string, page: number) => Promise<string[]>,
  manifest: (commit: string) => Promise<SchemaManifest | undefined>,
  tags: (page: number) => Promise<SchemaTag[]>,
): Promise<Map<string, string>> {
  const found = new Map<string, string>();

  for (const branch of ['main', 'preview']) {
    const pending = new Set(versions.filter(version => version.includes('-beta.') === (branch === 'preview')));
    let ref = branch;

    for (let page = 1; pending.size; page++) {
      const history = await commits(ref, page);

      if (page === 1 && history.length) {
        // Keep subsequent pages on the same history if upstream pushes during discovery.
        ref = history[0];
      }

      for (let index = 0; index < history.length && pending.size; index += 8) {
        const batch = history.slice(index, index + 8);
        const manifests = await Promise.all(batch.map(manifest));

        for (const [offset, sdk] of manifests.entries()) {
          if (sdk?.name === schemaPackage && pending.delete(sdk.version)) {
            found.set(sdk.version, batch[offset]);
          }
        }
      }

      if (history.length < historyPageSize) {
        break;
      }
    }
  }

  const missing = new Set(versions.filter(version => !found.has(version)));

  for (let page = 1; missing.size; page++) {
    const history = await tags(page);

    for (const tag of history) {
      if (!releaseTag.test(tag.name)) {
        continue;
      }

      const version = sdkVersionForTag(tag.name);

      if (!missing.has(version)) {
        continue;
      }

      const sdk = await manifest(tag.commit.sha);

      if (sdk?.name === schemaPackage && sdk.version === version) {
        missing.delete(version);
        found.set(version, tag.commit.sha);
      }
    }

    if (history.length < historyPageSize) {
      break;
    }
  }

  return found;
}
