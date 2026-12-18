import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { run, setup } from './fixtures.ts';

test('applies compiler options to each pack and shares manifest sources across configurations', async (t) => {
  const root = await setup(t, 'pack-scripts');
  const output = (path: string) => join(root, 'dist', path);
  const result = run(root, 'build');

  assert.equal(result.status, 0, result.stderr);

  for (const [pack, name, mode] of [
    ['gameplay', 'Test gameplay', 'gameplay artifact'],
    ['companion', 'Companion defaults', 'companion artifact'],
    ['resources', 'Generated resources', undefined],
  ] as const) {
    const manifest = JSON.parse(await readFile(output(pack + '/manifest.json'), 'utf8'));
    const generated = JSON.parse(await readFile(output(pack + '/data/settings.json'), 'utf8'));

    assert.equal(manifest.header.name, name);
    assert.deepEqual(generated, mode ? { name, mode } : { name });
  }

  const gameplay = await readFile(output('gameplay/scripts/main.js'), 'utf8');
  const companion = await readFile(output('companion/scripts/main.js'), 'utf8');

  assert.match(gameplay, /Test gameplay/);
  assert.match(companion, /Companion defaults/);
  assert.match(gameplay, /gameplay artifact/);
  assert.match(companion, /companion artifact/);
  assert.match(gameplay, /sourceMappingURL=main\.js\.map/);
  assert.doesNotMatch(companion, /sourceMappingURL/);
  await assert.rejects(stat(output('resources/scripts')), { code: 'ENOENT' });
});
