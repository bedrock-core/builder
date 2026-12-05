import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { exists, safe } from '../files.ts';
import { archiveCache, root, type TypeRelease } from '../releases.ts';
import { extractTgz } from './tar.ts';

export const schemaIntegrity = (bytes: Buffer): string => 'sha512-' + createHash('sha512').update(bytes).digest('base64');

export async function downloadSchemaCommit(commit: string): Promise<Buffer> {
  if (!/^[a-f0-9]{40}$/.test(commit)) {
    throw new Error('Invalid Mojang schema commit: ' + commit);
  }

  const url = `https://codeload.github.com/Mojang/bedrock-schemas/tar.gz/${commit}`;
  const response = await fetch(url, { signal: AbortSignal.timeout(60000) });

  if (!response.ok) {
    throw new Error(`Mojang schemas ${commit} returned HTTP ${response.status}`);
  }

  return Buffer.from(await response.arrayBuffer());
}

export async function withSchemaSdk<T>(release: TypeRelease, use: (directory: string) => Promise<T>): Promise<T> {
  const { schemaCommit: commit, schemaVersion: version } = release;
  const file = path.join(archiveCache, commit + '.tgz');
  const prefix = `bedrock-schemas-${commit}/`;

  await safe(root, file);
  await mkdir(archiveCache, { recursive: true });
  const directory = await mkdtemp(path.join(archiveCache, 'sdk-'));

  try {
    const cached = await exists(file);
    const bytes = cached ? await readFile(file) : await downloadSchemaCommit(commit);

    if (schemaIntegrity(bytes) !== release.schemaIntegrity) {
      throw new Error('Mojang schema SDK integrity mismatch for ' + commit);
    }

    if (!cached) {
      const temporary = path.join(directory, 'download.tgz');

      await writeFile(temporary, bytes);
      await rename(temporary, file);
    }

    for (const [name, content] of extractTgz(bytes)) {
      const relative = name.slice(prefix.length);

      if (!name.startsWith(prefix) || !/^(?:schemas\/|types\/|catalog\.json$|package\.json$|LICENSE$)/.test(relative)) {
        continue;
      }

      const target = path.join(directory, relative);

      await safe(directory, target);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, content);
    }

    const manifest = JSON.parse(await readFile(path.join(directory, 'package.json'), 'utf8')) as { name: string; version: string };

    if (manifest.name !== '@minecraft/bedrock-schemas' || manifest.version !== version) {
      throw new Error('Mojang schema SDK version mismatch for ' + version);
    }

    return await use(directory);
  } finally {
    await safe(root, directory);
    await rm(directory, { recursive: true, force: true });
  }
}
