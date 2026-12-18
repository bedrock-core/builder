import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export { build } from './build.ts';

export const cli = fileURLToPath(new URL(import.meta.url.endsWith('.ts') ? './cli.ts' : './cli.js', import.meta.url));

/** Copy a fixture into a disposable project and link the selected installed dependencies. */
export async function setupProject(t: { after(cleanup: () => Promise<void>): void }, fixture: string,
  dependencies: Readonly<Record<string, string>>, copyPackages: readonly string[] = []) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'bedrock-core-plugin-test-'));

  t.after(() => rm(root, { recursive: true, force: true }));
  await cp(fixture, root, {
    recursive: true,
    filter: path => !['dist', 'node_modules', '.bedrock-core', 'output'].includes(basename(path))
      && !basename(path).startsWith('.bedrock-core-builder-'),
  });

  for (const [name, path] of Object.entries(dependencies)) {
    const destination = join(root, 'node_modules', name);
    let source = resolve(path);

    if (copyPackages.includes(name)) {
      // Resolve the candidate's dependencies from this test installation, including nested requirements.
      const candidate = join(root, '.fixture-packages', name);

      await cp(join(source, 'src'), join(candidate, 'src'), { recursive: true });
      await cp(join(source, 'package.json'), join(candidate, 'package.json'));
      source = candidate;
    }

    await mkdir(dirname(destination), { recursive: true });
    await symlink(source, destination, process.platform === 'win32' ? 'junction' : 'dir');
  }

  return root;
}

/** Invoke the current Builder CLI in a test project. */
export function run(root: string, command: string, ...args: string[]) {
  const result = spawnSync(process.execPath, [cli, command, ...args], { cwd: root, encoding: 'utf8' });

  assert.ifError(result.error);

  return result;
}
