import type { ResolvedConfig } from './config.ts';
import type { BuildPackOptions, PackArtifacts, FileRef } from './index.ts';
import { native } from './native.ts';
import type { Pack, ScriptEntry } from './native.ts';

export interface RegisteredRule {
  name: string;
  packs: readonly string[];
  rule: BuildPackOptions;
  project?: { include: readonly string[]; exclude: readonly string[] };
  schedule?: PackArtifacts | ((pack: Pack) => PackArtifacts);
  select(files: readonly FileRef[]): readonly FileRef[];
}

interface JobSpec {
  id: string;
  after?: string[];
  requires?: readonly string[];
  importPrefixes?: readonly string[];
  imports?: readonly string[];
  produces?: readonly string[];
  producesPrefixes?: readonly string[];
  exclusive?: boolean;
}

export type FileJob = JobSpec & {
  kind: 'files';
  ruleIndex: number;
  pack: Pack;
  rule: RegisteredRule;
  files: FileRef[];
};

type ScriptJob = JobSpec & { kind: 'script'; pack: Pack; entry: ScriptEntry };
type BuildJob = FileJob | ScriptJob | (JobSpec & { kind: 'manifest' | 'finalize' | 'publish' });

interface GraphPlan {
  dependencies: Record<string, { job: string; artifacts: string[] }[]>;
  batches: string[][];
}

export function prepareJobs(
  config: ResolvedConfig,
  packs: readonly Pack[],
  rules: readonly RegisteredRule[],
  match: (pack: Pack, rule: RegisteredRule) => FileRef[],
  hasCompilerHooks: (pack: Pack, target: 'runtime' | 'build-time') => boolean,
  finalize = false,
) {
  const jobs: BuildJob[] = [{ id: 'manifest', kind: 'manifest', exclusive: true }];
  const fileJobs: FileJob[] = [];

  for (const pack of packs) {
    const entries = new Set(pack.entries.map(entry => entry.source));
    let barrier = 'manifest';

    rules.forEach((registration, index) => {
      if (!registration.packs.includes(pack.id)) {
        return;
      }

      const files = match(pack, registration).filter(file => !entries.has(file.path));

      if (!files.length && registration.rule.filter?.id !== undefined) {
        return;
      }

      const id = 'files:' + pack.id + ':' + registration.name + ':' + index;
      const selection = registration.schedule;
      const options = typeof selection === 'function' ? selection(pack) : selection;

      const job: FileJob = {
        id, kind: 'files', ruleIndex: index, pack, rule: registration, files,
        after: [barrier], requires: options?.requires, imports: options?.imports, importPrefixes: options?.importPrefixes,
        produces: options?.produces, producesPrefixes: options?.producesPrefixes,
        exclusive: hasCompilerHooks(pack, 'build-time'),
      };

      barrier = job.id;
      jobs.push(job);
      fileJobs.push(job);
    });
  }

  let preparation = fileJobs.length ? fileJobs.map(job => job.id) : ['manifest'];

  if (finalize) {
    jobs.push({ id: 'finalize', kind: 'finalize', after: preparation, exclusive: true });
    preparation = ['finalize'];
  }

  for (const pack of packs) {
    const imports = Object.values(config.packScripts.get(pack.id)?.generatedImports ?? {});

    for (const entry of pack.entries) {
      jobs.push({
        id: 'script:' + pack.id + ':' + entry.source, kind: 'script', pack, entry,
        after: preparation, imports, exclusive: hasCompilerHooks(pack, 'runtime'),
      });
    }
  }

  jobs.push({ id: 'publish', kind: 'publish', after: jobs.map(job => job.id), exclusive: true });

  const descriptions = jobs.map(job => ({
    id: job.id, after: job.after, requires: job.requires, imports: job.imports,
    ruleIndex: job.kind === 'files' ? job.ruleIndex : undefined, importPrefixes: job.importPrefixes,
    order: job.kind === 'files' ? job.rule.rule.order : undefined,
    produces: job.produces, producesPrefixes: job.producesPrefixes, exclusive: job.exclusive,
  }));
  const schedule = JSON.parse(native.planJobs(JSON.stringify(descriptions), config.concurrency)) as GraphPlan;
  const byId = new Map(jobs.map(job => [job.id, job]));
  const batches = schedule.batches.map(batch => batch.map(id => byId.get(id)!));

  return {
    fileJobs, batches,
    report: {
      concurrency: config.concurrency,
      jobs: jobs.map(job => ({
        id: job.id, kind: job.kind,
        ...(job.kind === 'files'
          ? { pack: job.pack.id, plugin: job.rule.name, inputs: job.files.map(file => file.path),
              hook: 'buildPack', order: job.rule.rule.order ?? null }
          : job.kind === 'script' ? { pack: job.pack.id, inputs: [job.entry.source] } : {}),
        dependencies: schedule.dependencies[job.id],
        produces: job.produces,
        producesPrefixes: job.producesPrefixes,
      })),
      batches: schedule.batches,
    },
  };
}
