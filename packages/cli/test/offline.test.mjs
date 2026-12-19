import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, access, mkdir, mkdtemp, rm, writeFile, realpath, readdir } from 'node:fs/promises';
import { test } from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { EventEmitter } from 'node:events';
import https from 'node:https';
import { createRequire, stripTypeScriptTypes } from 'node:module';
import { projectNameError } from '../src/prompts.ts';
import { replaceVariables } from '../src/utils.ts';
import { configurePackageManager, createProject, initializeGitRepository, installDependencies } from '../src/generator.ts';
import { build } from '../../../src/build.ts';
import { symlink } from 'node:fs/promises';
import { resourcePackReleaseVersion, UI_RESOURCE_PACK_UUID } from '../src/resource-pack.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const packageDir = path.resolve(here, '..');
const templateDir = path.join(packageDir, 'templates', 'bedrock-core');

async function scaffold(t, options = {}) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'bedrock-cli-scaffold-')));
  const previous = process.cwd();

  t.after(() => rm(root, { recursive: true, force: true }));
  t.mock.method(https, 'get', () => {
    const request = new EventEmitter();

    request.setTimeout = () => request;
    process.nextTick(() => request.emit('error', new Error('Offline render-pack check')));

    return request;
  });

  try {
    process.chdir(root);
    await createProject('quoted-scaffold', 'O\'Brien', 'Quoted "title", a \\ path and literal $&.', 'none', options);
  } finally {
    process.chdir(previous);
  }

  const project = path.join(root, 'quoted-scaffold');
  const pkg = JSON.parse(await readFile(path.join(project, 'package.json'), 'utf8'));

  for (const pack of options.preset === 'resource' ? ['BP'] : ['BP', 'RP']) {
    for (const file of ['en_US.lang', 'languages.json']) {
      await assert.rejects(access(path.join(project, 'packs', pack, 'texts', file)), { code: 'ENOENT' });
    }
  }

  for (const name of ['@minecraft/server', '@minecraft/server-ui', '@minecraft/server-gametest']) {
    const version = pkg.dependencies?.[name] ?? pkg.devDependencies?.[name];

    if (version) {
      const directory = path.join(project, 'node_modules', name);

      await mkdir(directory, { recursive: true });
      await writeFile(path.join(directory, 'package.json'), JSON.stringify({ name, version }));
    }
  }

  await mkdir(path.join(project, 'node_modules/@bedrock-core'), { recursive: true });
  await symlink(path.resolve(packageDir, '../..'), path.join(project, 'node_modules/@bedrock-core/builder'), 'junction');
  await assert.rejects(access(path.join(project, 'config.json')), { code: 'ENOENT' });
  const config = await readFile(path.join(project, 'config.mts'), 'utf8');

  assert.doesNotMatch(config, /\bprofile\(|profiles\.mts/);
  assert.match(config, /default:\s*\{\s*(?:plugins,\s*)?pretty:/);
  assert.match(config, /'build-optimized':\s*\{\s*(?:plugins,\s*)?packs:/);

  return project;
}

for (const preset of ['script', 'resource']) {
  test(`${preset} preset builds without Core runtime packages and separates display and stable identity`, async (t) => {
    const root = await scaffold(t, { preset, displayName: 'Human Name', creatorId: 'stable', packId: 'identity' });
    const pkg = await JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));

    assert.equal(pkg.devDependencies['eslint-plugin-react-hooks'], undefined);
    assert.equal(pkg.devDependencies['@types/node'], undefined);
    assert.equal(pkg.devDependencies['@types/picomatch'], undefined);
    await assert.rejects(access(path.join(root, 'tsconfig.build.json')), { code: 'ENOENT' });
    assert.doesNotMatch(await readFile(path.join(root, 'eslint.config.mjs'), 'utf8'), /@bedrock-core\/ui\/eslint/);
    await assert.rejects(access(path.join(root, 'eslint.base.mjs')));
    await assert.rejects(access(path.join(root, 'packs/BP/ui')));

    const authored = await JSON.parse(await readFile(path.join(root, preset === 'script' ? 'packs/BP/manifest.json' : 'packs/RP/manifest.json'), 'utf8'));
    const exported = createRequire(path.join(root, 'package.json')).resolve(`${pkg.name}/manifest.json`);

    assert.equal(await realpath(exported), await realpath(path.join(root, preset === 'script' ? 'packs/BP/manifest.json' : 'packs/RP/manifest.json')));
    assert.equal(authored.namespace, 'stable_identity');
    assert.ok(!authored.dependencies?.some(dependency => dependency.namespace));
    assert.equal(pkg.name, 'quoted-scaffold');
    assert.ok(Object.keys(pkg.dependencies).every(name => !name.startsWith('@bedrock-core/')));
    const result = await build({ config: path.join(root, 'config.mts'), profile: 'build' });

    assert.equal(result.packs.length, 1);
    const packId = preset === 'script' ? 'behaviorPack' : 'resourcePack';

    assert.equal((await JSON.parse(await readFile(path.join(result.packOutputs[packId], 'manifest.json'), 'utf8'))).header.version, pkg.version);
    assert.match(pkg.scripts['build:optimized'], /--packs build\/production --out dist/);
    assert.ok(pkg.devDependencies['@bedrock-core/bds-runner']);

    if (preset === 'script') {
      assert.equal(pkg.scripts.typecheck, 'node node_modules/typescript-native/bin/tsc --noEmit');
      assert.equal(pkg.devDependencies['typescript-native'], 'npm:typescript@7.1.2');
      assert.match(await readFile(path.join(result.packOutputs.behaviorPack, 'scripts/main.js'), 'utf8'), /Human Name/);
      const tested = await build({ config: path.join(root, 'config.mts'), profile: 'build-test' });
      const manifest = JSON.parse(await readFile(path.join(tested.packOutputs.behaviorPack, 'manifest.json'), 'utf8'));

      assert.equal(manifest.modules.find(module => module.type === 'script').entry, 'scripts/gametest.js');
      assert.ok(manifest.dependencies.some(dependency => dependency.module_name === '@minecraft/server-gametest'));
      assert.ok(!manifest.dependencies.some(dependency => dependency.pack || dependency.uuid));
      assert.ok(pkg.scripts['test:mc']);
      assert.match(pkg.scripts['test:mc:debug'], /--debug --keep-alive/);
      assert.match(pkg.scripts['test:mc:profile'], /--profile --profile-dir/);
      await assert.rejects(access(path.join(root, 'packs/RP')));
      await assert.rejects(access(path.join(root, 'packs/BP/scripts/settings.ts')));
    } else {
      assert.equal((await JSON.parse(await readFile(path.join(result.packOutputs.resourcePack, 'manifest.json'), 'utf8'))).metadata.product_type, undefined);
      const packTexts = path.join(result.packOutputs.resourcePack, 'texts');

      assert.deepEqual(JSON.parse(await readFile(path.join(packTexts, 'languages.json'), 'utf8')), ['en_US']);
      const lang = await readFile(path.join(packTexts, 'en_US.lang'), 'utf8');

      assert.match(lang, /^pack\.name=Human Name\r?$/m);
      assert.match(lang, /^pack\.description=Quoted /m);
      assert.equal(pkg.scripts['test:mc'], undefined);
      assert.equal(pkg.scripts['test:mc:debug'], undefined);
      assert.equal(pkg.scripts['test:mc:profile'], undefined);
      await assert.rejects(access(path.join(root, '.vscode/launch.json')));
      await assert.rejects(access(path.join(root, '.vscode/tasks.json')));
      await assert.rejects(access(path.join(root, 'packs/BP')));
    }

    const production = await build({ config: path.join(root, 'config.mts'), profile: 'build-optimized' });
    const input = path.join(root, 'build/production');

    assert.equal(path.dirname(production.packOutputs[packId]), input);
    assert.deepEqual(await readdir(input), [path.basename(production.packOutputs[packId])]);
    const manifest = JSON.parse(await readFile(path.join(production.packOutputs[packId], 'manifest.json'), 'utf8'));

    assert.ok(!manifest.dependencies?.some(dependency => dependency.module_name === '@minecraft/server-gametest'));
  });
}

test('full starter checks Node tooling separately from game scripts', async (t) => {
  const root = await scaffold(t);
  const read = async file => JSON.parse(await readFile(path.join(root, file), 'utf8'));
  const pkg = await read('package.json');
  const game = await read('tsconfig.json');
  const build = await read('tsconfig.build.json');

  assert.ok(pkg.devDependencies['@types/node']);
  assert.ok(pkg.devDependencies['@types/picomatch']);
  assert.equal(pkg.devDependencies['typescript-native'], 'npm:typescript@7.1.2');
  assert.match(pkg.scripts.typecheck, /-p tsconfig\.build\.json/);
  assert.deepEqual(game.compilerOptions.types, []);
  assert.deepEqual(build.compilerOptions.types, ['node']);
  assert.ok(build.files.includes('config.mts'));

  for (const dir of ['blocks', 'entities', 'loot_tables']) {
    const pattern = 'packs/BP/' + dir + '/**/*';

    assert.ok(build.include.includes(pattern));
    assert.ok(!game.include.includes(pattern));
  }
});

test('full starter connects the pack plugins, screens and test manifest', async (t) => {
  const root = await scaffold(t);
  const source = file => readFile(path.join(root, file), 'utf8');
  const pkg = JSON.parse(await source('package.json'));
  const config = await source('config.mts');
  const manifest = JSON.parse(await source('packs/BP/manifest.json'));
  const tested = JSON.parse(await source('packs/BP/manifest.test.json'));
  const resources = JSON.parse(await source('packs/RP/manifest.json'));

  assert.equal(manifest.namespace, resources.namespace);
  assert.deepEqual(manifest.metadata.authors, ['O\'Brien']);
  assert.equal(tested.modules.find(m => m.type === 'script').entry, 'scripts/gametest.ts');
  assert.equal(pkg.scripts.build, 'bc-builder build --profile build');
  assert.equal(pkg.scripts['build:test'], 'bc-builder build --profile build-test');
  assert.equal(pkg.scripts.watch, 'bc-builder watch --profile default');
  assert.equal(pkg.scripts['watch:test'], 'bc-builder watch --profile test');

  assert.ok(pkg.dependencies['@bedrock-core/server']);
  assert.equal(pkg.devDependencies['@bedrock-core/server-plugin'], undefined);
  assert.match(config, /^import \{ server \} from '@bedrock-core\/server\/plugin';$/m);

  for (const name of ['builder', 'builder-generator', 'ui-compiler']) {
    assert.ok(pkg.devDependencies['@bedrock-core/' + name]);
    assert.ok(config.includes('@bedrock-core/' + name + '\''));
  }

  assert.match(config, /^import \{ defineConfig \} from '@bedrock-core\/builder';$/m);
  assert.match(config, /^defineConfig\(\{/m);
  assert.doesNotMatch(config, /^export\b|\bmodule\s*:/m);
  assert.match(config, /manifest\.test\.json/);
  assert.match(config, /tsconfig\.test\.json/);
  const main = await source('packs/BP/scripts/main.ts');

  assert.match(main, /from '\.\/settings'/);
  assert.match(config, /i18n\(\), config\(\), guides\(\), ui\(\)/);
  assert.match(await source('packs/BP/scripts/settings.ts'), /export const configDef/);
  assert.match(main, /registerConfig\(configDef\)/);
  assert.match(main, /config\.world\.general\.greetingEnabled\.get\(\)/);
  assert.match(await source('packs/BP/scripts/settings.ts'), /world: \{/);
  await assert.rejects(source('packs/RP/ui/settings.ui.ts'), { code: 'ENOENT' });
  assert.match(main, /RP\/ui\/home\.screen/);
  assert.match(main, /RP\/texts/);
  await source('packs/RP/guides/en_US/intro.mdx');
  await source('packs/RP/ui/profile_form.screen.tsx');
  const locale = await source('packs/RP/texts/en_US.ts');
  const module = await import('data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(locale)));

  assert.equal(module.default.pack.description, 'Quoted "title", a \\ path and literal $&.');
});

test('positional project names use the same npm validation as prompts', () => {
  assert.equal(projectNameError('valid-addon'), undefined);
  assert.match(projectNameError('Invalid_Name') ?? '', /lowercase|name|character/i);
});

test('template replacement is literal and single-pass', () => {
  const result = replaceVariables(
    '{{DESCRIPTION}} / {{AUTHOR}} / {{UNKNOWN}}',
    { DESCRIPTION: '$& {{AUTHOR}}', AUTHOR: 'O\'Brien' },
  );

  assert.equal(result, '$& {{AUTHOR}} / O\'Brien / {{UNKNOWN}}');
});

test('published template keeps pack-safe Yarn config and ignores npm lockfiles', async () => {
  const yarnrc = await readFile(path.join(templateDir, 'yarnrc.yml'), 'utf8');
  const eslint = await readFile(path.join(templateDir, 'eslint.config.mjs'), 'utf8');
  const templatePackage = JSON.parse(await readFile(path.join(templateDir, 'package.json'), 'utf8'));

  assert.match(yarnrc, /nodeLinker:\s+node-modules/);
  assert.match(yarnrc, /npmPreapprovedPackages:/);
  assert.match(eslint, /package-lock\.json/);
  const builderPackage = JSON.parse(await readFile(path.resolve(packageDir, '..', '..', 'package.json'), 'utf8'));

  assert.match(templatePackage.dependencies['@bedrock-core/ui'], /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
  assert.equal(templatePackage.devDependencies['@bedrock-core/builder'], builderPackage.version);
  await assert.rejects(access(path.join(templateDir, '.yarnrc.yml')));
});

test('full starter configures the public UI hook preset with matching tooling peers', async (t) => {
  const root = await scaffold(t);
  const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  const config = await readFile(path.join(root, 'eslint.config.mjs'), 'utf8');

  assert.match(config, /from '@bedrock-core\/ui\/eslint'/);
  assert.match(config, /coreHooks\.configs\.recommended/);
  assert.doesNotMatch(config, /eslint\.base/);
  assert.equal(pkg.devDependencies['eslint-plugin-react-hooks'], '7.1.1');
  assert.equal(pkg.devDependencies.eslint, '^10.3.0');
  await assert.rejects(access(path.join(root, 'eslint.base.mjs')));
});

test('starter structure is preserved as the reusable server fixture', async () => {
  const templateStructure = await readFile(path.join(
    templateDir,
    'packs', 'BP', 'structures', 'example', 'the_addon_loads.mcstructure',
  ));
  const tests = await readFile(path.join(templateDir, 'packs', 'BP', 'scripts', 'tests', 'index.ts'), 'utf8');
  const digest = createHash('sha256').update(templateStructure).digest('hex');

  assert.equal(templateStructure.length, 480);
  assert.equal(digest, '98203c124f9eec57eff10848ef67aa301ff3c8471cc843cccbf9f014db15f2e9');
  assert.match(tests, /structureName\('example:the_addon_loads'\)/);
});

test('template behavior manifests select one compatible asset independently of the UI patch', async () => {
  const templatePackage = JSON.parse(await readFile(path.join(templateDir, 'package.json'), 'utf8'));
  const [uiMajor, uiMinor, uiPatch] = templatePackage.dependencies['@bedrock-core/ui'].split('.').map(Number);
  let selected;

  for (const file of ['manifest.json', 'manifest.test.json']) {
    const manifest = JSON.parse(await readFile(path.join(templateDir, 'packs', 'BP', file), 'utf8'));
    const dependency = manifest.dependencies.find(({ uuid }) => uuid === UI_RESOURCE_PACK_UUID);
    const [major, minor, patch] = resourcePackReleaseVersion(dependency.version).split('.').map(Number);

    assert.equal(major, uiMajor);
    assert.equal(minor, uiMinor);
    assert.ok(patch <= uiPatch);

    if (selected) {
      assert.equal(dependency.version, selected);
    }

    selected = dependency.version;
    assert.equal(dependency?.description, undefined);
  }
});

test('the CLI requests the asset selected by the pack dependency', async (t) => {
  const output = t.mock.method(console, 'info', () => {});
  const root = await scaffold(t);
  const manifest = JSON.parse(await readFile(path.join(root, 'packs/BP/manifest.json'), 'utf8'));
  const dependency = manifest.dependencies.find(entry => entry.uuid === UI_RESOURCE_PACK_UUID);
  const version = resourcePackReleaseVersion(dependency.version);
  const tag = encodeURIComponent('@bedrock-core/ui@' + version);
  const expected = 'https://github.com/bedrock-core/ui/releases/download/' + tag + '/core-ui-' + version + '.mcpack';

  assert.ok(https.get.mock.calls.some(call => call.arguments[0] === expected));
  assert.ok(output.mock.calls.some(call => call.arguments.some(value => String(value).includes('/releases/tag/' + tag))));
});

test('asset release versions retain prerelease identity and reject invalid manifests', () => {
  assert.equal(resourcePackReleaseVersion('1.14.0'), '0.14.0');
  assert.equal(resourcePackReleaseVersion('2.3.4-rc.1+abc'), '1.3.4-rc.1+abc');

  for (const invalid of ['latest', '0.14.0', '1.14', '1.14.0/other']) {
    assert.throws(() => resourcePackReleaseVersion(invalid), /exact version/);
  }
});

test('dependency installation follows the selected package manager', async () => {
  const calls = [];

  const run = async (command, args, cwd) => {
    calls.push({ command, args, cwd });
  };

  await installDependencies('yarn', '/project', run);
  assert.deepEqual(calls.splice(0), [
    { command: 'corepack', args: ['enable'], cwd: '/project' },
    { command: 'yarn', args: ['install'], cwd: '/project' },
  ]);

  await installDependencies('npm', '/project', run);
  assert.deepEqual(calls.splice(0), [
    { command: 'npm', args: ['install'], cwd: '/project' },
  ]);

  await installDependencies('pnpm', '/project', run);
  assert.deepEqual(calls.splice(0), [
    { command: 'corepack', args: ['enable'], cwd: '/project' },
    { command: 'corepack', args: ['use', 'pnpm@latest'], cwd: '/project' },
  ]);

  await installDependencies('none', '/project', run);
  assert.deepEqual(calls, []);
});

test('project generation initializes Git without creating a commit', async () => {
  const calls = [];

  const run = async (command, args, cwd) => {
    calls.push({ command, args, cwd });
  };

  assert.equal(await initializeGitRepository('/project', run), true);

  assert.deepEqual(calls, [
    { command: 'git', args: ['init', '--quiet'], cwd: '/project' },
  ]);
});

test('project generation continues when Git is unavailable', async () => {
  assert.equal(await initializeGitRepository('/project', async () => {
    throw new Error('spawn git ENOENT');
  }), false);
});

test('non-Yarn scaffolds do not retain Yarn-only project metadata', async (t) => {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'bedrock-cli-manager-')));

  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'test', packageManager: 'yarn@4.18.0' }));
  await writeFile(path.join(dir, '.yarnrc.yml'), 'nodeLinker: node-modules\n');

  await configurePackageManager('npm', dir);

  const manifest = JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8'));

  assert.equal(manifest.packageManager, undefined);
  await assert.rejects(access(path.join(dir, '.yarnrc.yml')));
});

test('Yarn scaffolds have their own project boundary without truncating an existing lock', async (t) => {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'bedrock-cli-yarn-')));

  t.after(() => rm(dir, { recursive: true, force: true }));
  await configurePackageManager('yarn', dir);
  assert.equal(await readFile(path.join(dir, 'yarn.lock'), 'utf8'), '');
  await writeFile(path.join(dir, 'yarn.lock'), 'existing lock\n');
  await configurePackageManager('yarn', dir);
  assert.equal(await readFile(path.join(dir, 'yarn.lock'), 'utf8'), 'existing lock\n');
});

test('pnpm scaffolds use a conventional hoisted node_modules layout', async (t) => {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'bedrock-cli-pnpm-')));

  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'test', packageManager: 'yarn@4.18.0' }));
  await writeFile(path.join(dir, '.yarnrc.yml'), 'nodeLinker: node-modules\n');

  await configurePackageManager('pnpm', dir);

  assert.equal(await readFile(path.join(dir, 'pnpm-workspace.yaml'), 'utf8'), 'nodeLinker: hoisted\nallowBuilds:\n  esbuild: true\n');
  await assert.rejects(access(path.join(dir, '.yarnrc.yml')));
});

test('skipping installation leaves a manager-neutral manifest', async (t) => {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'bedrock-cli-skip-')));

  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'test', packageManager: 'yarn@4.18.0' }));
  await writeFile(path.join(dir, '.yarnrc.yml'), 'nodeLinker: node-modules\n');

  await configurePackageManager('none', dir);

  const manifest = JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8'));

  assert.equal(manifest.packageManager, undefined);
  await access(path.join(dir, '.yarnrc.yml'));
});
