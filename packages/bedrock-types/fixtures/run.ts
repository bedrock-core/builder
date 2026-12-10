import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { parse, type ParseError } from 'jsonc-parser';
import { API } from 'typescript-native/sync';
import { createDocumentChecker, declaredCategories, documentLiteral } from '../../validation/src/document-types.ts';
import { buildBedrockTypes } from '../src/build.ts';
import { readSampleEntries, sampleArchive } from '../src/inputs/metadata.ts';
import { archiveCache, metadataSource, readReleases, root } from '../src/releases.ts';
import { fixtureCases } from './cases.ts';
import { checkCreatorFixtures } from './creator.ts';
import { runNative, type NativeOptions } from './native.ts';
import { authored, samples, type Seed } from './seeds.ts';

interface FixtureOptions {
  version: string;
  distribution?: string;
  variants?: number;
  creatorToolsRoot?: string;
  reportFile?: string;
  native?: NativeOptions;
}

async function loadSamples(archive: string): Promise<Seed[]> {
  const pending = new Set<string>(samples);
  const seeds: Seed[] = [];

  await readSampleEntries(archive, name => pending.has(name), (name, bytes) => {
    const errors: ParseError[] = [];
    const document: unknown = parse(bytes.toString('utf8').replace(/^\uFEFF/, ''), errors, { allowTrailingComma: true });

    if (errors.length) {
      throw new Error('Invalid pinned sample: ' + name);
    }

    const slash = name.indexOf('/');

    seeds.push({ kind: name.startsWith('behavior_pack/') ? 'behavior' : 'resource', file: name.slice(slash + 1), document });
    pending.delete(name);
  });

  if (pending.size) {
    throw new Error('Missing fixture samples in the pinned archive: ' + [...pending].join(', '));
  }

  return seeds.sort((a, b) => a.kind.localeCompare(b.kind, 'en') || a.file.localeCompare(b.file, 'en'));
}

export async function runFixtures({ version, distribution, variants = 8, creatorToolsRoot = root, reportFile, native }: FixtureOptions) {
  if (!Number.isSafeInteger(variants) || variants < 1) {
    throw new Error('--variants must be a positive integer');
  }

  const releases = await readReleases();
  const release = Object.hasOwn(releases, version) ? releases[version] : undefined;

  if (!release) {
    throw new Error('Unknown Bedrock Types version: ' + version);
  }

  const declarations = distribution ?? (await buildBedrockTypes(version)).outputPath;
  const archive = await sampleArchive(metadataSource(release), archiveCache, process.env.BC_NATIVE_SCHEMA_ARCHIVE);
  const engine = release.schemaVersion.split('-')[0];
  const cases = fixtureCases([...authored(engine), ...await loadSamples(archive)], engine, variants);
  const controls = cases.filter(entry => entry.batch === 'control');
  const covered = new Set(controls.map(entry => entry.category));
  const generated = path.join(import.meta.dirname, 'generated');

  await mkdir(generated, { recursive: true });
  const output = await mkdtemp(path.join(generated, version + '-'));
  const failures: string[] = [];

  using api = new API();
  const declared = declaredCategories(api, path.join(declarations, 'documents.d.ts'));
  const missing = [...declared].filter(category => !covered.has(category)).sort();
  const unknown = [...covered].filter(category => !declared.has(category)).sort();

  if (missing.length || unknown.length) {
    failures.push('DocumentTypes coverage changed. Missing fixture: ' + missing.join(', ') + '. Unknown category: ' + unknown.join(', '));
  }

  const inputs = cases.filter(entry => declared.has(entry.category));
  const findings = createDocumentChecker(api, declarations)(inputs.map(entry => ({
    category: entry.category, literal: documentLiteral(entry.document),
  })));
  const byCase = new Map(inputs.map((entry, index) => [entry, findings[index]]));
  const batchReports = [];
  const results = [];

  for (const { batch, part, report: creator, entries, isolated } of await checkCreatorFixtures(
    output, engine, release.schemaVersion, creatorToolsRoot, cases,
  )) {
    batchReports.push({ batch, part, ...creator, diagnostics: creator.diagnostics.filter(issue =>
      !entries.some(entry => issue.pack === entry.kind && issue.file === entry.file),
    ) });

    if (!creator.rules.length && !isolated) {
      failures.push(batch + part + ': ' + (creator.diagnostics[0]?.message ?? 'Creator Tools ran no rules'));
    }

    for (const entry of entries) {
      const { kind, file, category, pointer, mutation, expectedTypes, expectedCreatorError } = entry;
      const typeFindings = byCase.get(entry);
      const types = typeFindings && (typeFindings.length ? 'reject' : 'accept');
      const diagnostics = creator.diagnostics.filter(issue => issue.pack === kind && issue.file === file);
      const creatorErrors = diagnostics.filter(issue => issue.severity === 'error');
      const creatorOutcome = creator.rules.length ? (creatorErrors.length ? 'error' : 'no-file-error') : 'no-report';
      const creatorFindings = [...Map.groupBy(diagnostics, issue => issue.severity + '/' + issue.rule).values()]
        .map((issues) => {
          const { rule, severity } = issues[0];

          return { rule, severity, count: issues.length, examples: severity === 'error' ? issues : issues.slice(0, 3) };
        });

      results.push({
        kind, file, category, batch, pointer, mutation, expectedTypes, expectedCreatorError,
        types, typeFindings, creatorOutcome, creatorFindings, creatorPart: part,
      });

      const label = batch + '/' + kind + '/' + file;

      if (expectedTypes && types !== expectedTypes) {
        failures.push(label + ': expected TypeScript to ' + expectedTypes + ', got ' + (types ?? 'no result'));
      }

      if (expectedCreatorError && !creatorErrors.some(issue => issue.rule === expectedCreatorError)) {
        failures.push(label + ': expected Creator Tools error ' + expectedCreatorError);
      }

      if (expectedCreatorError === null && creatorOutcome !== 'no-file-error') {
        failures.push(label + ': expected Creator Tools to report no file error');
      }

      if (isolated && types !== 'reject') {
        failures.push(label + ': Creator Tools failed to report on a TypeScript-accepted case');
      }
    }
  }

  const bds = native && await runNative(output, engine, cases, native).catch((error: unknown) => ({
    version: native.version,
    channel: native.channel,
    status: 'failed',
    failures: ['BDS setup or reporting failed: ' + (error instanceof Error ? error.message : String(error))],
  }));

  if (bds) {
    failures.push(...bds.failures);
  }

  const counts = {
    categories: covered.size,
    controls: controls.length,
    cases: results.length,
    typesRejected: results.filter(entry => entry.types === 'reject').length,
    creatorFileErrors: results.filter(entry => entry.creatorOutcome === 'error').length,
    creatorNoReport: results.filter(entry => entry.creatorOutcome === 'no-report').length,
    typeAcceptCreatorError: results.filter(entry => entry.types === 'accept' && entry.creatorOutcome === 'error').length,
    typeRejectNoCreatorFileError: results.filter(entry => entry.types === 'reject' && entry.creatorOutcome === 'no-file-error').length,
  };
  const report = path.join(output, 'report.json');

  await writeFile(report, JSON.stringify({
    version, release, counts, failures, cases: results, creatorBatches: batchReports, bds: bds ?? { status: 'not-run' },
  }, null, 2) + '\n');

  if (reportFile) {
    await mkdir(path.dirname(reportFile), { recursive: true });
    await copyFile(report, reportFile);
  }

  console.info(`Bedrock Types fixtures ${version} ${JSON.stringify(counts)}\n${report}`);

  if (failures.length) {
    throw new Error(failures.join('\n'));
  }

  return { counts, report };
}

async function main() {
  const { values } = parseArgs({
    options: {
      'version': { type: 'string' },
      'variants': { type: 'string' },
      'creator-tools': { type: 'string' },
      'report': { type: 'string' },
      'bds-runner': { type: 'string' },
      'bds-version': { type: 'string' },
      'bds-channel': { type: 'string' },
      'bds-cache': { type: 'string' },
      'bds-port': { type: 'string' },
      'server-api': { type: 'string' },
      'gametest-api': { type: 'string' },
      'offline': { type: 'boolean' },
    },
  });
  const runner = values['bds-runner'];
  const bdsVersion = values['bds-version'];
  const channel = values['bds-channel'];
  const serverApi = values['server-api'];
  const gameTestApi = values['gametest-api'];
  const bdsCache = values['bds-cache'];
  const port = values['bds-port'] === undefined ? undefined : Number(values['bds-port']);

  if ((bdsVersion || channel || serverApi || gameTestApi || bdsCache || port !== undefined || values.offline) && !runner) {
    throw new Error('BDS options require --bds-runner');
  }

  if (runner && (!bdsVersion || !serverApi || (channel !== 'stable' && channel !== 'preview'))) {
    throw new Error('BDS requires --bds-version, --bds-channel stable|preview, and --server-api');
  }

  if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65534)) {
    throw new Error('--bds-port must be an integer from 1 to 65534');
  }

  const version = values.version ?? JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).version;

  await runFixtures({
    version, variants: values.variants === undefined ? undefined : Number(values.variants),
    creatorToolsRoot: values['creator-tools'], reportFile: values.report,
    native: runner && bdsVersion && serverApi && (channel === 'stable' || channel === 'preview')
      ? {
          runner, version: bdsVersion, channel, serverApi, gameTestApi, cache: bdsCache, port, offline: values.offline,
        }
      : undefined,
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  await main();
}
