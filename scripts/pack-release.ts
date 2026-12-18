import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ReleasePackage } from './publish-release.ts';
import { yarn } from './yarn.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const directory = join(root, '.bedrock-core/release/tarballs');
const archives: (ReleasePackage & { integrity: string })[] = [];

await mkdir(directory, { recursive: true });

for (const name of ['index.json', 'verified.json', 'verified-linux-x64.json', 'verified-win32-x64.json']) {
  await rm(join(directory, name), { force: true });
}

execFileSync(process.execPath, ['scripts/build-native.ts', '--release'], { cwd: root, stdio: 'inherit' });
const binaries = join(root, 'dist/native');
const platform = `${process.platform}-${process.arch}.node`;

await rm(binaries, { recursive: true, force: true });
await mkdir(binaries, { recursive: true });
await copyFile(join(root, '.bedrock-core/release/native', platform), join(binaries, platform));

if (process.env.BUILDER_EXTRA_NATIVE) {
  const other = resolve(process.env.BUILDER_EXTRA_NATIVE);
  const expected = process.platform === 'win32' ? 'linux-x64.node' : 'win32-x64.node';

  if (basename(other) !== expected) {
    throw new Error('Expected the other release binary ' + expected);
  }

  await copyFile(other, join(binaries, expected));
}

for (const workspace of ['.', 'packages/generator', 'packages/validation', 'packages/bedrock-types', 'packages/cli']) {
  const project = join(root, workspace);
  const { name, version } = JSON.parse(await readFile(join(project, 'package.json'), 'utf8')) as { name: string; version: string };

  if (name.startsWith('@bedrock-core/builder')) {
    await rm(join(project, 'dist/src'), { recursive: true, force: true });
    execFileSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '-p', 'tsconfig.release.json'],
      { cwd: project, stdio: 'inherit' });
  }

  const file = name.split('/')[1] + '-' + version + '.tgz';

  yarn(['workspace', name, 'pack', '--out', join(directory, file)], root);
  const integrity = 'sha512-' + createHash('sha512').update(await readFile(join(directory, file))).digest('base64');

  archives.push({ name, version, workspace, file, integrity });
}

await writeFile(join(directory, 'index.json'), JSON.stringify(archives, null, 2) + '\n');
