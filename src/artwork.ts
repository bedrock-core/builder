import { readFile } from 'node:fs/promises';
import type { FileArtifact } from './index.ts';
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

export async function packIcons(packs: readonly Pack[]): Promise<FileArtifact[]> {
  const artifacts: FileArtifact[] = [];
  const resources = packs.filter(pack => pack.kind === 'resource');
  const owners = packs.filter(pack => pack.kind === 'behavior' && pack.namespace !== undefined);
  const icons = new Map(await Promise.all([...resources, ...owners.filter(owner =>
    resources.some(resource => owner.dependencies.includes(resource.id)))].map(async pack => [pack.id, await packIcon(pack)] as const)));

  for (const resource of resources) {
    const ownIcon = icons.get(resource.id);
    const textures = new Map<string, Buffer>();

    if (ownIcon) {
      textures.set(resource.namespace ?? resource.id, ownIcon);
    }

    for (const owner of owners) {
      const namespace = owner.namespace!;
      const icon = icons.get(owner.id) ?? ownIcon;

      if (icon && owner.dependencies.includes(resource.id) && !textures.has(namespace)) {
        textures.set(namespace, icon);
      }
    }

    for (const [namespace, icon] of textures) {
      const path = 'textures/' + namespace + '/pack_icon.png';
      const authored = resource.files.find(file => file.path.toLowerCase() === path.toLowerCase());

      if (authored && !(await readFile(authored.absolutePath)).equals(icon)) {
        throw new Error('Pack icon would overwrite a different texture: ' + path);
      }

      artifacts.push({ pack: resource.id, path, kind: 'binary', content: icon });
    }
  }

  return artifacts;
}
