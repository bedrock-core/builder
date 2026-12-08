import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { BuildPlugin } from '@bedrock-core/builder';
import { checkCreatorTools, validatePackContent, type ContentValidationOptions } from './content.ts';

export type ValidationOptions = Pick<ContentValidationOptions, 'mode' | 'typesRoot' | 'creatorTools'>;

/** Check the complete staged packs before Builder publishes them. */
export function validation(options: ValidationOptions = {}): BuildPlugin {
  return {
    name: 'validation',
    setup(api) {
      const signatures = new Map<string, Promise<string>>();
      const signatureByInputs = new WeakMap<readonly string[], Promise<string>>();
      const { creatorTools, ...checkOptions } = options;
      const projectRoot = api.root;
      const targetVersion = api.project.targetVersion;

      api.validate(async (context) => {
        const result = await validatePackContent({
          ...checkOptions, projectRoot, targetVersion,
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
      });

      if (creatorTools) {
        api.validatePackSet(async (context) => {
          const packs = context.packs.map(pack => ({ id: pack.id, kind: pack.kind, path: join(context.directory, pack.id) }));
          const result = await checkCreatorTools(packs, { projectRoot, ...creatorTools }, undefined, targetVersion);

          for (const issue of result.diagnostics) {
            console.warn(issue.pack + '/' + issue.file + ': ' + issue.message);
          }
        });
      }
    },
  };
}

export default validation;
