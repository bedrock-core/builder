import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ContentPack } from '../../validation/src/content.ts';
import type { Seed } from './seeds.ts';

export async function writeJson(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(value, null, 2) + '\n');
}

export async function writePack(
  output: string,
  engine: string,
  entries: readonly Seed[],
  script?: { serverApi: string; gameTestApi: string },
): Promise<ContentPack[]> {
  const packs: ContentPack[] = [];

  for (const [kind, documents] of Map.groupBy(entries, entry => entry.kind)) {
    const directory = path.join(output, kind);
    const manifestVersion = [1, 0, 0];
    const contentModule = { type: kind === 'behavior' ? 'data' : 'resources', uuid: randomUUID(), version: manifestVersion };
    const modules: object[] = [contentModule];
    const dependencies: object[] = [];

    if (script && kind === 'behavior') {
      modules.push({ type: 'script', language: 'javascript', entry: 'scripts/main.js', uuid: randomUUID(), version: manifestVersion });
      dependencies.push(
        { module_name: '@minecraft/server', version: script.serverApi },
        { module_name: '@minecraft/server-gametest', version: script.gameTestApi },
      );
    }

    await writeJson(path.join(directory, 'manifest.json'), {
      format_version: 2,
      header: {
        name: 'Bedrock Types Fixtures ' + kind,
        description: 'Document compatibility fixtures',
        uuid: randomUUID(),
        version: manifestVersion,
        min_engine_version: engine.split('.').map(Number),
      },
      modules,
      ...(dependencies.length ? { dependencies } : {}),
      ...(kind === 'resource' ? { capabilities: ['pbr'] } : {}),
      metadata: { authors: ['@bedrock-core'] },
    });

    for (const entry of documents) {
      await writeJson(path.join(directory, entry.file), entry.document);
    }

    packs.push({ id: kind, path: directory, kind });
  }

  return packs;
}
