import { readFile } from 'node:fs/promises';
import type { ArtworkRouting, FileArtifact } from './index.ts';
import type { Pack } from './native.ts';

const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

async function packIcon(pack: Pack): Promise<Buffer | undefined> {
  const input = pack.files.find(file => file.path === 'pack_icon.png');

  if (!input) {
    return;
  }

  const bytes = await readFile(input.absolutePath);

  if (!bytes.subarray(0, png.length).equals(png)) {
    throw new Error('Artwork must be PNG: ' + input.absolutePath);
  }

  return bytes;
}

export async function addonArtwork(packs: readonly Pack[], routing: ArtworkRouting = {}): Promise<FileArtifact[]> {
  const artifacts: FileArtifact[] = [];
  const owners = packs.filter(pack => pack.entries.length && pack.namespace !== undefined);

  for (const owner of owners) {
    const candidates = packs.filter(pack => pack.kind === 'resource' && owner.dependencies.includes(pack.id));

    if (!candidates.length) {
      continue;
    }

    const ownerIcon = await packIcon(owner);
    const icons = new Map(await Promise.all(candidates.map(async pack => [pack.id, await packIcon(pack)] as const)));

    if (!ownerIcon && ![...icons.values()].some(Boolean)) {
      continue;
    }

    const explicit = routing.owner === owner.id || (routing.owner === undefined && owners.length === 1)
      ? routing.resourcePack
      : undefined;
    const resource = explicit
      ? candidates.find(pack => pack.id === explicit)
      : candidates.length === 1 ? candidates[0] : undefined;

    if (!resource) {
      const details = candidates.map(candidate => candidate.id).join(', ');

      throw new Error('Pack ' + owner.id + ' needs an explicit resource destination; direct local candidates: ' + details);
    }

    const bytes = ownerIcon ?? icons.get(resource.id);

    if (!bytes) {
      continue;
    }

    const path = 'textures/' + owner.namespace + '/pack_icon.png';
    const original = resource.files.find(file => file.path.toLowerCase() === path.toLowerCase());

    if (original && !(await readFile(original.absolutePath)).equals(bytes)) {
      throw new Error('Artwork would overwrite a different texture: ' + path);
    }

    artifacts.push({ pack: resource.id, path, kind: 'binary', content: bytes });
  }

  return artifacts;
}
