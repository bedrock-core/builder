import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { BuildHooks, BuildPlugin, PackInfo } from '@bedrock-core/builder';
import { checkCreatorTools, validatePackDocuments, type ContentValidationOptions } from './content.ts';

export type ValidationOptions = Pick<ContentValidationOptions, 'mode' | 'typesRoot'>;

function targetVersion(pack: PackInfo): string | undefined {
  const header = pack.manifest.header;

  if (header && typeof header === 'object' && !Array.isArray(header) && typeof header.min_engine_version === 'string') {
    return header.min_engine_version;
  }
}

/** Check the complete staged packs before Builder publishes them. */
export function validation(options: ValidationOptions = {}): BuildPlugin {
  return {
    name: 'validation',
    configResolved(api): BuildHooks {
      const signatures = new Map<string, Promise<string>>();
      const signatureByInputs = new WeakMap<readonly string[], Promise<string>>();
      const projectRoot = api.root;

      const validatePack: BuildHooks['validatePack'] = async (context) => {
        const result = await validatePackDocuments({
          ...options, projectRoot, targetVersion: targetVersion(context.pack),
          packs: [{ id: context.pack.id, kind: context.pack.kind, path: context.directory }],
          async reuse(file, dependencies, revision, check) {
            let types = '';

            if (dependencies.length) {
              let signature = signatureByInputs.get(dependencies);

              if (!signature) {
                const key = JSON.stringify(dependencies);

                signature = signatures.get(key);

                if (!signature) {
                  context.observe(dependencies);
                  signature = Promise.all(dependencies.map(async path => [path, createHash('sha256').update(await readFile(path)).digest('hex')]))
                    .then(inputs => createHash('sha256').update(JSON.stringify(inputs)).digest('hex'));
                  signatures.set(key, signature);
                }

                signatureByInputs.set(dependencies, signature);
              }

              types = await signature;
            }

            const contents = createHash('sha256').update(await readFile(file)).digest('hex');

            return context.reuse([revision, types, contents], check);
          },
        });

        if (result.typesIssue) {
          console.warn(result.typesIssue);
        }

        for (const issue of result.files.flatMap(file => file.diagnostics)) {
          console.warn(issue.pack + '/' + issue.file + issue.pointer + ': ' + issue.message);
        }
      };

      const validatePackSet: BuildHooks['validatePackSet'] = async (context) => {
        const packs = context.packs.map(pack => ({
          id: pack.id, kind: pack.kind, path: join(context.directory, pack.id), targetVersion: targetVersion(pack),
        }));
        const result = await checkCreatorTools(packs, { projectRoot });

        for (const issue of result.diagnostics) {
          console.warn(issue.pack + '/' + issue.file + ': ' + issue.message);
        }
      };

      return { validatePack, validatePackSet };
    },
  };
}

export default validation;
