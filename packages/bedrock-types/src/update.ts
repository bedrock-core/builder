import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { auditRelease } from './audit.ts';
import { diffReleases } from './diff.ts';
import { findSchemaCommits, historyPageSize, type SchemaManifest, type SchemaTag } from './inputs/schema-history.ts';
import { downloadSchemaCommit, schemaIntegrity } from './inputs/sdk.ts';
import { compareVersions, readReleases, releasesFile, reportsRoot, releaseTag, sdkVersionForTag, validateRelease, type TypeRelease } from './releases.ts';

interface UpstreamRelease {
  tag_name: string;
  draft: boolean;
  prerelease: boolean;
  assets: { name: string; digest?: string; browser_download_url: string }[];
}

async function github<T>(repository: 'bedrock-schemas' | 'bedrock-samples', request: string): Promise<T>;
async function github<T>(repository: 'bedrock-schemas' | 'bedrock-samples', request: string, allowMissing: true): Promise<T | undefined>;

async function github<T>(repository: 'bedrock-schemas' | 'bedrock-samples', request: string, allowMissing = false): Promise<T | undefined> {
  const token = process.env.GITHUB_TOKEN;
  const response = await fetch(`https://api.github.com/repos/Mojang/${repository}/${request}`, {
    headers: { Accept: 'application/vnd.github+json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    signal: AbortSignal.timeout(30000),
  });

  if (allowMissing && response.status === 404) {
    return undefined;
  }

  if (!response.ok) {
    throw new Error(`Mojang ${repository} ${request} returned HTTP ${response.status}`);
  }

  return await response.json() as T;
}

async function schemaManifest(commit: string): Promise<SchemaManifest | undefined> {
  const response = await fetch(`https://raw.githubusercontent.com/Mojang/bedrock-schemas/${commit}/package.json`, {
    signal: AbortSignal.timeout(30000),
  });

  if (response.status === 404) {
    return undefined;
  }

  if (!response.ok) {
    throw new Error(`Mojang schema manifest ${commit} returned HTTP ${response.status}`);
  }

  return await response.json() as SchemaManifest;
}

function samplesPin(sample: UpstreamRelease | undefined): Pick<TypeRelease, 'samplesTag' | 'samplesSha256'> | undefined {
  if (!sample) {
    return undefined;
  }

  const tag = sample.tag_name;
  const filename = `bedrock-samples-${tag}-full.zip`;
  const asset = sample.assets.find(asset => asset.name === filename);
  const sha256 = /^sha256:([a-f0-9]{64})$/.exec(asset?.digest ?? '')?.[1];

  if (sha256 && asset?.browser_download_url === `https://github.com/Mojang/bedrock-samples/releases/download/${tag}/${filename}`) {
    return { samplesTag: tag, samplesSha256: sha256 };
  }
}

const published = (release: UpstreamRelease): boolean => !release.draft && releaseTag.test(release.tag_name)
  && release.prerelease === release.tag_name.endsWith('-preview');
const { values } = parseArgs({
  options: { 'tag': { type: 'string' }, 'game': { type: 'string', multiple: true }, 'pins-only': { type: 'boolean' } },
});

if ((values.tag && (values.game || !releaseTag.test(values.tag))) || values.game?.some(game => !releaseTag.test('v' + game))) {
  throw new Error('Use a Mojang release tag or a four-part game version with the Preview suffix where applicable.');
}

const games = (values.game ?? (values.tag ? [values.tag.slice(1)] : undefined))?.map((game) => {
  const [, line, , preview] = releaseTag.exec('v' + game)!;
  const [edition, year, drop] = line.split('.').map(Number);

  return { tag: 'v' + game, line: [edition, year, Math.floor(drop / 10) * 10].join('.'), preview: Boolean(preview) };
});

const pins = await readReleases();
const samples = await github<UpstreamRelease[]>('bedrock-samples', 'releases?per_page=100');
const historicalTags = new Set(games?.filter(game => (game.preview || values.tag) && !samples.some(sample => sample.tag_name === game.tag))
  .map(game => game.tag));
const historicalSamples = await Promise.all([...historicalTags].map(tag => github<UpstreamRelease>('bedrock-samples', 'releases/tags/' + tag, true)));
const sampleReleases = [...samples, ...historicalSamples.filter(sample => sample !== undefined)].filter(published)
  .sort((left, right) => compareVersions(right.tag_name, left.tag_name));
const reviewedSamples = new Set(Object.values(pins).map(pin => pin.samplesTag));
const newestStable = Object.keys(pins).filter(version => !version.endsWith('-preview')).sort(compareVersions).at(-1);

async function waiting(message: string): Promise<void> {
  console.info(message);

  if (process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY, '- ' + message + '\n');
  }
}

const requestedSamples = games
  ? games.map(game => sampleReleases.find(sample => game.preview || values.tag
      ? sample.tag_name === game.tag
      : !sample.prerelease && releaseTag.exec(sample.tag_name)![1] === game.line && compareVersions(sample.tag_name, game.tag) <= 0))
  : [sampleReleases.find(sample => !sample.prerelease), sampleReleases.find(sample => sample.prerelease)];
const snapshots = new Map<string, Pick<TypeRelease, 'samplesTag' | 'samplesSha256'>>();

for (const [index, sample] of requestedSamples.entries()) {
  if (!sample) {
    const request = games?.[index];

    if (request) {
      await waiting(`Waiting for a Samples release matching ${request.tag}.`);
    }

    continue;
  }

  const version = sample.tag_name.slice(3);

  if (reviewedSamples.has(sample.tag_name) || Object.hasOwn(pins, version)
    || (!games && !sample.prerelease && newestStable && compareVersions(version, newestStable) <= 0)) {
    continue;
  }

  const source = samplesPin(sample);

  if (!source) {
    await waiting(`Waiting for a checksummed Samples archive for ${sample.tag_name}.`);
    continue;
  }

  snapshots.set(version, source);
}

const commits = await findSchemaCommits([...snapshots.values()].map(source => sdkVersionForTag(source.samplesTag)), async (ref, page) => {
  const entries = await github<{ sha: string }[]>('bedrock-schemas', `commits?sha=${ref}&per_page=${historyPageSize}&page=${page}`);

  return entries.map(entry => entry.sha);
}, schemaManifest, page => github<SchemaTag[]>('bedrock-schemas', `tags?per_page=${historyPageSize}&page=${page}`));

const additions: Record<string, TypeRelease> = {};

for (const [version, source] of snapshots) {
  const schemaVersion = sdkVersionForTag(source.samplesTag);
  const schemaCommit = commits.get(schemaVersion);

  if (!schemaCommit) {
    await waiting(`Waiting for Mojang schemas ${schemaVersion} for ${source.samplesTag}.`);
    continue;
  }

  additions[version] = {
    schemaVersion, schemaCommit,
    schemaIntegrity: schemaIntegrity(await downloadSchemaCommit(schemaCommit)),
    ...source,
  };
}

const versions = Object.keys(additions).sort(compareVersions);
const output = process.env.GITHUB_OUTPUT;

if (output) {
  await appendFile(output, 'updated=' + Boolean(versions.length) + '\n');
}

if (!versions.length) {
  console.info('No new Bedrock schema source pairs were found.');
} else {
  const releases = { ...pins, ...additions };
  const ordered = Object.keys(releases).sort(compareVersions);
  const summary = ['| Types version | Schema SDK | Bedrock samples | New findings | Dist files changed |', '| --- | --- | --- | ---: | ---: |'];

  for (const version of versions) {
    validateRelease(version, additions[version]);
  }

  await writeFile(releasesFile, JSON.stringify(Object.fromEntries(ordered.map(version => [version, releases[version]])), null, 2) + '\n');

  for (const version of values['pins-only'] ? [] : versions) {
    const pin = additions[version];
    const schema = `[${pin.schemaCommit.slice(0, 12)}](https://github.com/Mojang/bedrock-schemas/commit/${pin.schemaCommit})`;
    const sources = `| ${version} | ${pin.schemaVersion} (${schema}) | ${pin.samplesTag} |`;

    try {
      const audit = await auditRelease(version);
      const index = ordered.indexOf(version);
      const baseline = ordered[index - 1] ?? ordered[index + 1];
      const diff = baseline ? await diffReleases(baseline, version) : undefined;

      summary.push(sources + ` ${audit.counts.newIssues} | ${diff ? diff.added.length + diff.changed.length + diff.removed.length : '—'} |`);

      if (audit.counts.newIssues || audit.counts.resolved) {
        if (output) {
          await appendFile(output, 'review=true\n');
        }

        console.warn('::warning::Review the Types audit findings for ' + version);
      }
    } catch (error) {
      const directory = path.join(reportsRoot, version);

      await mkdir(directory, { recursive: true });
      await writeFile(path.join(directory, 'audit-error.txt'), String(error) + '\n');
      console.error(error);
      summary.push(sources + ' Review generation failure | — |');
      process.exitCode = 1;
    }
  }

  console.info(summary.join('\n'));

  if (process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY, summary.join('\n') + '\n');
  }
}
