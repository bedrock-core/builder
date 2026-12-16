import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { syncBuilderTemplate, syncCliTemplate } from '../sync-cli-template.mjs';

test('template synchronization follows each owning package and keeps Navigation independent', (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), 'cli-version-sync-'));

  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const root = path.join(directory, 'builder');
  const template = 'builder/packages/cli/templates/bedrock-core';

  const put = (file, data) => {
    const target = path.join(directory, file);

    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, JSON.stringify(data));
  };

  for (const [file, version] of [
    ['builder/package.json', '0.1.0'],
    ['builder/packages/generator/package.json', '0.2.0'],
    ['builder/packages/bedrock-types/package.json', '26.50.5'],
    ['ui/packages/ui-compiler/package.json', '0.5.0'],
    ['server/packages/server-plugin/package.json', '0.1.1'],
    ['ui/package.json', '0.13.0'],
    ['ui/packages/navigation/package.json', '0.14.0'],
    ['ui/packages/ore-styled/package.json', '0.10.0'],
    ['ui/packages/ui-runtime/package.json', '0.13.1'],
    ['apps/packages/config/package.json', '0.4.0'],
    ['apps/packages/guides/package.json', '0.3.0'],
    ['server/packages/i18n/package.json', '0.2.0'],
    ['server/packages/observable/package.json', '1.1.0'],
    ['server/packages/server-runtime/package.json', '0.2.2'],
    ['server/package.json', '0.2.1'],
    ['bds-runner/package.json', '0.2.0'],
  ]) { put(file, { version, ...file === 'ui/package.json' ? { peerDependencies: { 'eslint': '^10.3.0', 'eslint-plugin-react-hooks': '7.1.1' } } : {} }); }

  put('ui/packages/resource-pack/packs/RP/manifest.json', { header: { uuid: 'shared-ui', version: '1.13.0' } });
  put(template + '/package.json', { dependencies: {}, devDependencies: {} });
  const runnerConfigFile = template + '/bds-runner.json';
  const runnerConfig = { version: '1.26.51.1', channel: 'stable' };

  put(runnerConfigFile, runnerConfig);

  for (const name of ['manifest.json', 'manifest.test.json']) {
    put(template + '/packs/BP/' + name, { dependencies: [{ uuid: 'shared-ui', version: '1.12.1' }] });
  }

  syncCliTemplate(root);
  const pkg = JSON.parse(readFileSync(path.join(directory, template, 'package.json'), 'utf8'));

  assert.equal(pkg.dependencies['@bedrock-core/navigation'], '0.14.0');
  assert.equal(pkg.dependencies['@bedrock-core/ore-styled'], '0.10.0');
  assert.equal(pkg.dependencies['@bedrock-core/ui'], '0.13.0');
  assert.equal(pkg.dependencies['@bedrock-core/ui-runtime'], '0.13.1');
  assert.equal(pkg.devDependencies['@bedrock-core/ui-compiler'], '0.5.0');
  assert.equal(pkg.devDependencies['@bedrock-core/server-plugin'], '0.1.1');
  assert.equal(pkg.devDependencies.eslint, '^10.3.0');
  assert.equal(pkg.devDependencies['eslint-plugin-react-hooks'], '7.1.1');
  assert.equal(pkg.dependencies['@bedrock-core/config'], '^0.4.0');
  assert.equal(pkg.dependencies['@bedrock-core/guides'], '^0.3.0');
  assert.equal(pkg.dependencies['@bedrock-core/observable'], '^1.1.0');
  assert.equal(pkg.dependencies['@bedrock-core/server'], '^0.2.1');
  assert.equal(pkg.dependencies['@bedrock-core/server-runtime'], '^0.2.2');
  assert.equal(pkg.devDependencies['@bedrock-core/bds-runner'], '^0.2.0');
  assert.deepEqual(JSON.parse(readFileSync(path.join(directory, runnerConfigFile), 'utf8')), runnerConfig);
  assert.equal(pkg.devDependencies['@bedrock-core/builder-generator'], '0.2.0');
  assert.equal(pkg.devDependencies['@bedrock-core/bedrock-types'], '~26.50.5');

  for (const name of ['manifest.json', 'manifest.test.json']) {
    const manifest = JSON.parse(readFileSync(path.join(directory, template, 'packs/BP', name), 'utf8'));

    assert.equal(manifest.dependencies[0].version, '1.13.0');
  }

  const ui = JSON.parse(readFileSync(path.join(directory, 'ui/package.json'), 'utf8'));

  ui.version = '0.13.2';
  put('ui/package.json', ui);
  put('bds-runner/package.json', { version: '1.0.0' });
  syncCliTemplate(root);
  const stable = JSON.parse(readFileSync(path.join(directory, template, 'package.json'), 'utf8'));

  assert.equal(stable.dependencies['@bedrock-core/ui'], '0.13.2');
  assert.equal(stable.devDependencies['@bedrock-core/bds-runner'], '1.0.0');
  assert.deepEqual(JSON.parse(readFileSync(path.join(directory, runnerConfigFile), 'utf8')), {
    ...runnerConfig, $schema: 'https://bedrock-core.drav.dev/schemas/bds-runner/1.0.0/config.schema.json',
  });

  for (const name of ['manifest.json', 'manifest.test.json']) {
    const manifest = JSON.parse(readFileSync(path.join(directory, template, 'packs/BP', name), 'utf8'));

    assert.equal(manifest.dependencies[0].version, '1.13.0');
  }
});

test('Builder release versioning updates the starter without sibling repositories', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'cli-builder-version-'));

  t.after(() => rmSync(root, { recursive: true, force: true }));
  const template = path.join(root, 'packages/cli/templates/bedrock-core/package.json');

  mkdirSync(path.dirname(template), { recursive: true });
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version: '1.0.0-beta.1' }));
  mkdirSync(path.join(root, 'packages/generator'), { recursive: true });
  mkdirSync(path.join(root, 'packages/bedrock-types'), { recursive: true });
  writeFileSync(path.join(root, 'packages/generator/package.json'), JSON.stringify({ version: '1.0.0-beta.1' }));
  writeFileSync(path.join(root, 'packages/bedrock-types/package.json'), JSON.stringify({ version: '26.60.5' }));
  const original = {
    dependencies: { '@bedrock-core/ui': '0.14.0', '@bedrock-core/navigation': '0.13.1' },
    devDependencies: { '@bedrock-core/builder': '0.1.1', 'typescript': '5.9.3' },
  };

  writeFileSync(template, JSON.stringify(original));

  assert.deepEqual(syncBuilderTemplate(root), { builderVersion: '1.0.0-beta.1' });
  const pkg = JSON.parse(readFileSync(template, 'utf8'));

  assert.equal(pkg.devDependencies['@bedrock-core/builder'], '1.0.0-beta.1');
  assert.equal(pkg.devDependencies['@bedrock-core/builder-generator'], '1.0.0-beta.1');
  assert.equal(pkg.devDependencies['@bedrock-core/bedrock-types'], '~26.60.5');
  assert.equal(pkg.devDependencies.typescript, original.devDependencies.typescript);
  assert.deepEqual(pkg.dependencies, original.dependencies);
});
