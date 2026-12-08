import assert from 'node:assert/strict';
import { readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { run, setup } from './fixtures.ts';

test('reads JSON5 and JSONC pack files and publishes strict JSON', async (t) => {
  const root = await setup(t, 'json-compat');
  const source = join(root, 'packs/resources');
  const output = join(root, 'dist/resources');
  const read = async (path: string) => JSON.parse(await readFile(join(output, path), 'utf8'));
  const authored = join(source, 'data/amount.json');
  const contents = '{ amount: 0x10, // JSON5 syntax in a .json source.\n}';

  await writeFile(authored, contents);

  const first = run(root, 'build', '--profile', 'alternate');

  assert.equal(first.status, 0, first.stderr);
  assert.equal((await read('manifest.json')).header.name, 'Alternate formats');
  assert.deepEqual(await read('data/amount.json'), { amount: 16 });
  assert.equal(await readFile(authored, 'utf8'), contents);
  assert.deepEqual(await read('data/phrases.json'), { title: 'Supplies' });
  assert.deepEqual(await read('texts/languages.json'), ['es_ES', 'en_US']);
  const defs = (await read('ui/_ui_defs.json')).ui_defs;

  assert.ok(defs.includes('ui/shared.json'));
  const files = await readdir(output, { recursive: true });

  assert.ok(files.every(path => !/\.json[5c]$/i.test(path)));

  const collision = join(source, 'data/phrases.json5');

  await writeFile(collision, '{ title: "Collision" }');
  const conflicting = run(root, 'build', '--profile', 'alternate');

  assert.notEqual(conflicting.status, 0);
  assert.match(conflicting.stderr, /conflict|multiple|duplicate/i);
  await rm(collision);
  await writeFile(authored, '{ amount: Infinity }');
  const invalid = run(root, 'build', '--profile', 'alternate');

  assert.notEqual(invalid.status, 0);
  assert.match(invalid.stderr, /amount\.json.*finite/);
  assert.deepEqual(await read('data/amount.json'), { amount: 16 });
});
