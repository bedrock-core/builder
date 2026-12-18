import { spawnSync } from 'node:child_process';
import { copyFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../native/', import.meta.url));
const target = join(root, 'target');
const release = process.argv.includes('--release');
const result = spawnSync('cargo', ['build', '--locked', ...release ? ['--release'] : [], '--manifest-path', join(root, 'Cargo.toml'), '--target-dir', target], { stdio: 'inherit' });

if (result.error) {
  throw result.error;
}

if (result.status !== 0) {
  process.exit(result.status ?? 1);
}

const library = {
  win32: 'bedrock_core_builder_native.dll',
  darwin: 'libbedrock_core_builder_native.dylib',
  linux: 'libbedrock_core_builder_native.so',
}[process.platform as 'win32' | 'darwin' | 'linux'];

if (!library) {
  throw new Error('Unsupported native build platform: ' + process.platform);
}

if (release) {
  const output = join(root, '../.bedrock-core/release/native');

  await mkdir(output, { recursive: true });
  await copyFile(join(target, 'release', library), join(output, `${process.platform}-${process.arch}.node`));
} else {
  await copyFile(join(target, 'debug', library), join(root, 'builder.node'));
}
