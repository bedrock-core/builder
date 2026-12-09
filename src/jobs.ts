import type { ResolvedConfig } from './config.ts';
import type { FileJobOptions, FileRef, FileRule } from './index.ts';
import { native } from './native.ts';
import type { Pack, ScriptEntry } from './native.ts';

export interface RegisteredRule {
  name: string;
  packs: readonly string[];
  rule: FileRule;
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
  const previousClaimant = new Map<string, string>();
  let barrier = 'manifest';
  const afterBarrier: string[] = [];

  for (const pack of packs) {
    const entries = new Set(pack.entries.map(entry => entry.source));

    rules.forEach((registration, index) => {
      const files = match(pack, registration).filter(file => !entries.has(file.path));

      if (!files.length) {
        return;
      }

      const id = 'files:' + pack.id + ':' + registration.name + ':' + index;
      const selection = registration.rule.schedule;
      const options: FileJobOptions | undefined = typeof selection === 'function' ? selection(pack) : selection;
      const after = new Set([barrier]);

      for (const file of files) {
        const previous = previousClaimant.get(file.absolutePath);

        if (previous !== undefined) {
          after.add(previous);
        }

        if (registration.rule.consume !== false) {
          previousClaimant.set(file.absolutePath, id);
        }
      }

      // Rules with implicit dependencies keep their position in the file traversal.
      if (options === undefined) {
        afterBarrier.forEach(job => after.add(job));
        barrier = id;
        afterBarrier.length = 0;
      } else {
        afterBarrier.push(id);
      }

      const job: FileJob = {
        id, kind: 'files', pack, rule: registration, files,
        after: [...after], requires: options?.requires, imports: options?.imports, importPrefixes: options?.importPrefixes,
        produces: options?.produces, producesPrefixes: options?.producesPrefixes,
        exclusive: options?.parallel !== true || hasCompilerHooks(pack, 'build-time'),
      };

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

  const declared = fileJobs.flatMap(job => job.produces ?? []);

  for (const job of fileJobs) {
    if (job.importPrefixes?.length) {
      const picked = declared.filter(id => job.importPrefixes!.some(prefix => id.startsWith(prefix)));

      job.imports = [...new Set([...job.imports ?? [], ...picked])];
    }
  }

  const descriptions = jobs.map(job => ({
    id: job.id, after: job.after, requires: job.requires, imports: job.imports,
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
          ? { pack: job.pack.id, inputs: job.files.map(file => file.path) }
          : job.kind === 'script' ? { pack: job.pack.id, inputs: [job.entry.source] } : {}),
        dependencies: schedule.dependencies[job.id],
        produces: job.produces,
        producesPrefixes: job.producesPrefixes,
      })),
      batches: schedule.batches,
    },
  };
}
