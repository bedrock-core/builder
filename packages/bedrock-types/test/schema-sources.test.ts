import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findSchemaCommits, historyPageSize } from '../src/inputs/schema-history.ts';
import { metadataSource, readReleases, sdkVersionForTag, validateRelease, type TypeRelease } from '../src/releases.ts';

test('finds exact SDK versions in the correct branch without losing the older Preview line', async () => {
  const firstPage = ['27-head', '27-original', ...Array.from({ length: historyPageSize - 2 }, (_, index) => `later-${index}`)];
  const requests: [string, number][] = [];
  const versions: Record<string, string> = {
    'retail': '1.26.60', '27-head': '1.27.0-beta.20', '27-original': '1.27.0-beta.20', '26-snapshot': '1.26.70-beta.26',
  };
  const result = await findSchemaCommits(Object.values(versions), async (ref, page) => {
    requests.push([ref, page]);

    if (ref === 'main') {
      return ['retail'];
    }

    if (ref === 'preview') {
      return firstPage;
    }

    assert.equal(ref, '27-head');
    assert.equal(page, 2);

    return ['26-snapshot'];
  }, async commit => versions[commit] ? { name: '@minecraft/bedrock-schemas', version: versions[commit] } : undefined,
  async () => assert.fail('Matching branch commits should take priority over tags'));

  assert.deepEqual(requests, [['main', 1], ['preview', 1], ['27-head', 2]]);
  assert.deepEqual([...result], [['1.26.60', 'retail'], ['1.27.0-beta.20', '27-head'], ['1.26.70-beta.26', '26-snapshot']]);
});

test('finds historical Git tags outside the active branch and verifies the package version', async () => {
  const result = await findSchemaCommits(['1.26.50'], async () => ['retail'], async sha => ({
    name: '@minecraft/bedrock-schemas',
    version: sha === 'retail-26.50' ? '1.26.50' : '1.26.60',
  }), async () => [
    { name: 'v1.26.50.27', commit: { sha: 'retail' } },
    { name: 'v1.26.50.26', commit: { sha: 'retail-26.50' } },
  ]);

  assert.deepEqual([...result], [['1.26.50', 'retail-26.50']]);
});

test('preserves the 26.50 Samples alias and rejects mixed GitHub schema and Samples revisions', async () => {
  const releases = await readReleases();

  assert.equal(releases['26.50.5'].samplesTag, 'v1.26.50.4');
  const pin: TypeRelease = {
    schemaVersion: sdkVersionForTag('v1.26.70.26-preview'),
    schemaCommit: 'a'.repeat(40),
    schemaIntegrity: 'sha512-' + Buffer.alloc(64).toString('base64'),
    samplesTag: 'v1.26.70.26-preview',
    samplesSha256: 'b'.repeat(64),
  };

  validateRelease('26.70.26-preview', pin);
  assert.equal(metadataSource(pin).componentVersion, '1.26.70');
  assert.throws(() => validateRelease('26.70.26-preview', { ...pin, schemaVersion: '1.26.70-beta.24' }), /mixed-track/);
  assert.throws(() => validateRelease('26.70.26-preview', { ...pin, samplesTag: 'v1.26.70.24-preview' }), /mixed-track/);
  assert.throws(() => validateRelease('26.70.26-preview', { ...pin, schemaCommit: 'preview' }), /mixed-track/);
});
