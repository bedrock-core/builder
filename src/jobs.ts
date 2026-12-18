import type { ResolvedConfig } from './config.ts';
import type { BuildPackOptions, PackArtifacts, FileRef } from './index.ts';
import { native } from './native.ts';
import type { Pack, ScriptEntry } from './native.ts';

export interface RegisteredRule {
  name: string;
  files: ReadonlyMap<string, FileRef[]>;
  rule: BuildPackOptions;
  project?: { include: readonly string[]; exclude: readonly string[] };
  schedule?: PackArtifacts | ((pack: Pack) => PackArtifacts);
}

interface JobSpec {
  id: string;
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
  hasCompilerHooks: (pack: Pack, target: 'runtime' | 'build-time') => boolean,
  finalize = false,
) {
  const jobs: BuildJob[] = [{ id: 'manifest', kind: 'manifest', exclusive: true }];
  const fileJobs: FileJob[] = [];

  for (const pack of packs) {
    rules.forEach((registration, index) => {
      const files = registration.files.get(pack.id);

      if (!files || (!files.length && registration.rule.filter?.id !== undefined)) {
        return;
      }

      const id = 'files:' + pack.id + ':' + registration.name + ':' + index;
      const selection = registration.schedule;
      const options = typeof selection === 'function' ? selection(pack) : selection;

      const job: FileJob = {
        id, kind: 'files', ruleIndex: index, pack, rule: registration, files,
        requires: options?.requires, imports: options?.imports, importPrefixes: options?.importPrefixes,
        produces: options?.produces, producesPrefixes: options?.producesPrefixes,
        exclusive: hasCompilerHooks(pack, 'build-time'),
      };

      jobs.push(job);
      fileJobs.push(job);
    });
  }

  if (finalize) {
    jobs.push({ id: 'finalize', kind: 'finalize', exclusive: true });
  }

  for (const pack of packs) {
    const imports = Object.values(config.packScripts.get(pack.id)?.generatedImports ?? {});

    for (const entry of pack.entries) {
      jobs.push({
        id: 'script:' + pack.id + ':' + entry.source, kind: 'script', pack, entry,
        imports, exclusive: hasCompilerHooks(pack, 'runtime'),
      });
    }
  }

  jobs.push({ id: 'publish', kind: 'publish', exclusive: true });

  const descriptions = jobs.map(job => ({
    id: job.id, kind: job.kind, pack: job.kind === 'files' ? job.pack.id : undefined, requires: job.requires, imports: job.imports,
    ruleIndex: job.kind === 'files' ? job.ruleIndex : undefined, importPrefixes: job.importPrefixes,
    order: job.kind === 'files' ? job.rule.rule.order : undefined,
    produces: job.produces, producesPrefixes: job.producesPrefixes, exclusive: job.exclusive,
  }));
  const ledger = new native.ArtifactLedger();
  const schedule = JSON.parse(ledger.plan(JSON.stringify(descriptions), config.concurrency)) as GraphPlan;
  const byId = new Map(jobs.map(job => [job.id, job]));
  const batches = schedule.batches.map(batch => batch.map(id => byId.get(id)!));

  return {
    fileJobs, batches, ledger,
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
