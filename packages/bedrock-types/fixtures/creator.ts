import path from 'node:path';
import { validateWithCreatorTools, type CreatorToolsResult } from '../../validation/src/creator-tools.ts';
import type { FixtureCase } from './cases.ts';
import { writePack } from './packs.ts';

export async function checkCreatorFixtures(
  output: string,
  engine: string,
  target: string,
  projectRoot: string,
  cases: readonly FixtureCase[],
) {
  const reports: { batch: string; part: string; report: CreatorToolsResult; entries: readonly FixtureCase[]; isolated?: boolean }[] = [];

  async function check(batch: string, entries: readonly FixtureCase[], part = ''): Promise<void> {
    const packs = await writePack(path.join(output, 'packs', batch, part), engine, entries);
    const report = await validateWithCreatorTools(packs, { projectRoot }, undefined, target);
    const exploratory = entries.every(entry => !entry.expectedTypes && entry.expectedCreatorError === undefined);
    const incomplete = exploratory && !report.rules.length && report.diagnostics
      .some(issue => issue.rule === 'MCT' && issue.message.endsWith('Creator Tools returned no validation project.'));

    if (incomplete && entries.length > 1) {
      // Isolate malformed documents that prevent Creator Tools from reporting on other cases.
      reports.push({ batch, part, report, entries: [], isolated: true });
      const midpoint = Math.ceil(entries.length / 2);

      await check(batch, entries.slice(0, midpoint), part + 'a');
      await check(batch, entries.slice(midpoint), part + 'b');
    } else {
      reports.push({ batch, part, report, entries, isolated: incomplete });
    }
  }

  const batches = [...Map.groupBy(cases, entry => entry.batch)];
  const pending = batches.values();

  await Promise.all(Array.from({ length: 4 }, async () => {
    for (const [batch, entries] of pending) {
      await check(batch, entries);
    }
  }));

  return reports.sort((a, b) => a.batch.localeCompare(b.batch, 'en', { numeric: true }) || a.part.localeCompare(b.part, 'en'));
}
