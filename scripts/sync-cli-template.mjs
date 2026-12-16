#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
const repository = fileURLToPath(new URL('../', import.meta.url));
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const save = (file, value) => writeFileSync(file, JSON.stringify(value, null, '\t') + '\n');

function builderVersions(root) {
  return {
    '@bedrock-core/builder': read(resolve(root, 'package.json')).version,
    '@bedrock-core/builder-generator': read(resolve(root, 'packages/generator/package.json')).version,
    '@bedrock-core/bedrock-types': '~' + read(resolve(root, 'packages/bedrock-types/package.json')).version,
  };
}

/** Update the starter's build tooling and document types from their owning packages. */
export function syncBuilderTemplate(root = repository) {
  const file = resolve(root, 'packages/cli/templates/bedrock-core/package.json');
  const pkg = read(file);
  const versions = builderVersions(root);
  const builderVersion = versions['@bedrock-core/builder'];

  Object.assign(pkg.devDependencies, versions);
  save(file, pkg);

  return { builderVersion };
}

/** Align starter dependencies with the versioned owning checkouts. */
export function syncCliTemplate(root = repository, uiRoot = resolve(root, '../ui')) {
  const template = resolve(root, 'packages/cli/templates/bedrock-core');
  const ui = read(resolve(uiRoot, 'package.json'));
  const uiVersion = ui.version;
  const builderVersion = read(resolve(root, 'package.json')).version;
  const render = read(resolve(uiRoot, 'packages/resource-pack/packs/RP/manifest.json'));
  const navigationVersion = read(resolve(uiRoot, 'packages/navigation/package.json')).version;
  const packageFile = resolve(template, 'package.json');
  const pkg = read(packageFile);
  const versions = {
    '@bedrock-core/config': read(resolve(root, '../apps/packages/config/package.json')).version,
    '@bedrock-core/guides': read(resolve(root, '../apps/packages/guides/package.json')).version,
    '@bedrock-core/i18n': read(resolve(root, '../server/packages/i18n/package.json')).version,
    '@bedrock-core/observable': read(resolve(root, '../server/packages/observable/package.json')).version,
    '@bedrock-core/server': read(resolve(root, '../server/package.json')).version,
    '@bedrock-core/server-runtime': read(resolve(root, '../server/packages/server-runtime/package.json')).version,
  };

  if (typeof render.header?.uuid !== 'string' || typeof render.header?.version !== 'string') {
    throw new Error('The UI checkout must contain a versioned render-pack manifest');
  }

  for (const [name, version] of Object.entries(versions)) {
    pkg.dependencies[name] = '^' + version;
  }

  pkg.dependencies['@bedrock-core/ui'] = uiVersion;
  pkg.dependencies['@bedrock-core/ui-runtime'] = read(resolve(uiRoot, 'packages/ui-runtime/package.json')).version;
  pkg.dependencies['@bedrock-core/ore-styled'] = read(resolve(uiRoot, 'packages/ore-styled/package.json')).version;

  for (const name of ['eslint', 'eslint-plugin-react-hooks']) {
    const version = ui.peerDependencies?.[name];

    if (typeof version !== 'string') {
      throw new Error('The UI package must declare its ' + name + ' lint peer');
    }

    pkg.devDependencies[name] = version;
  }

  pkg.dependencies['@bedrock-core/navigation'] = navigationVersion;
  Object.assign(pkg.devDependencies, builderVersions(root));
  pkg.devDependencies['@bedrock-core/server-plugin'] = read(resolve(root, '../server/packages/server-plugin/package.json')).version;
  pkg.devDependencies['@bedrock-core/ui-compiler'] = read(resolve(uiRoot, 'packages/ui-compiler/package.json')).version;
  const runnerVersion = read(resolve(root, '../bds-runner/package.json')).version;
  const hasHostedSchema = /^[1-9]\d*\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:\+[0-9A-Za-z.-]+)?$/.test(runnerVersion);
  const runnerConfigFile = resolve(template, 'bds-runner.json');
  const runnerConfig = read(runnerConfigFile);

  pkg.devDependencies['@bedrock-core/bds-runner'] = hasHostedSchema ? runnerVersion : '^' + runnerVersion;

  if (hasHostedSchema) {
    runnerConfig.$schema = `https://bedrock-core.drav.dev/schemas/bds-runner/${runnerVersion}/config.schema.json`;
  } else {
    delete runnerConfig.$schema;
  }

  const manifests = ['manifest.json', 'manifest.test.json'].map((name) => {
    const file = resolve(template, 'packs/BP', name);
    const manifest = read(file);
    const dependency = manifest.dependencies?.find(entry => entry.uuid === render.header.uuid);

    if (!dependency) {
      throw new Error(name + ' must declare render pack ' + render.header.uuid);
    }

    dependency.version = render.header.version;
    delete dependency.description;

    return { file, manifest };
  });

  save(packageFile, pkg);
  writeFileSync(runnerConfigFile, JSON.stringify(runnerConfig, null, 2) + '\n');

  for (const { file, manifest } of manifests) {
    save(file, manifest);
  }

  return { builderVersion, uiVersion, navigationVersion, renderVersion: render.header.version };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = process.argv[2] === '--builder-only'
    ? syncBuilderTemplate()
    : syncCliTemplate(repository, resolve(repository, process.argv[2] ?? '../ui'));

  console.info('@bedrock-core: CLI template pins ' + JSON.stringify(result));
}
