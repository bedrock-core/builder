import type { Artifact, BuildPlugin, FileContext, FileRef, JsonFormatting, PluginContext } from '@bedrock-core/builder';
import { declaration, evaluateTemplate, source } from './evaluate.ts';

export interface GeneratorSettings {
  include?: string | string[];
  exclude?: string | string[];
  tsconfig?: string;
  generatedImports?: Readonly<Record<string, string>>;
  pretty?: JsonFormatting | false;
  /** Persist generated results for templates that depend only on observed inputs. */
  cache?: boolean;
}

const reserved = /^(?:scripts|guides)\//;
const resourceSource = /^(?:ui|texts)\/.*(?<!\.json)\.tsx?$/;

function hasDefaultExport(parseSync: PluginContext['javascript']['parseSync'], file: string, text: string): boolean {
  return parseSync(file, text).program.body.some(node =>
    (node.type === 'ExportDefaultDeclaration' && node.declaration.type !== 'TSInterfaceDeclaration')
    || (node.type === 'ExportNamedDeclaration' && node.exportKind !== 'type'
      && node.specifiers.some(specifier => specifier.exported.type === 'Identifier'
        ? specifier.exported.name === 'default'
        : specifier.exported.value === 'default')));
}

async function generate(file: FileRef, context: FileContext, settings: GeneratorSettings, parseSync: PluginContext['javascript']['parseSync']): Promise<Artifact[] | undefined> {
  if (declaration.test(file.path) || reserved.test(file.path)
    || (context.pack.kind === 'resource' && resourceSource.test(file.path))) {
    return undefined;
  }

  if (!source.test(file.path)) {
    throw new Error('Template must be a TS/JS source file inside its project: ' + file.path);
  }

  if (settings.include === undefined && !hasDefaultExport(parseSync, file.path, await context.readText(file))) {
    return undefined;
  }

  const { documents, inputs } = await evaluateTemplate(file, context.evaluateModule, {
    tsconfig: settings.tsconfig, generatedImports: settings.generatedImports,
  });

  context.consume(inputs.filter(path => /\.(?:ts|tsx|mts|cts)$/.test(path)));

  return documents.map(document => ({ ...document, kind: 'json', pack: context.pack.id,
    replaceSource: true, id: 'generator:' + context.pack.id + ':' + document.path, pretty: settings.pretty ?? context.pretty ?? false }));
}

export function generator(settings: GeneratorSettings = {}): BuildPlugin {
  return {
    name: 'generator',
    configResolved({ javascript }) {
      return {
        buildPack: {
          filter: { id: { include: settings.include ?? '**/*.ts', exclude: settings.exclude } },
          projectRelative: settings.include !== undefined,
          artifacts: pack => ({
            imports: Object.values(settings.generatedImports ?? {}),
            producesPrefixes: ['generator:' + pack.id + ':'],
          }),
          async handler(pack) {
            const outputs: Artifact[] = [];

            for (const file of this.files) {
              const compile = async (context: FileContext) => {
                const result = await generate(file, context, settings, javascript.parseSync);

                if (result) {
                  context.consume([file.absolutePath]);
                }

                return result;
              };

              const artifacts = settings.cache
                ? await this.reuse('generator:' + pack.id + ':' + file.path, [settings, file.absolutePath], async (watch, context) => {
                    await watch(file.absolutePath);

                    return compile(context);
                  })
                : await compile(this);

              if (artifacts) {
                outputs.push(...artifacts);
              }
            }

            return outputs;
          },
        },
      };
    },
  };
}

export default generator;
