import type { Artifact, BuildPlugin, FileContext, FileRef, JsonFormatting, PluginApi } from '@bedrock-core/builder';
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

const reserved = /^(?:scripts|guides|i18n)\//;
const resourceSource = /^(?:ui|texts)\/.*(?<!\.json)\.tsx?$/;

function hasDefaultExport(parseSync: PluginApi['javascript']['parseSync'], file: string, text: string): boolean {
  return parseSync(file, text).program.body.some(node =>
    (node.type === 'ExportDefaultDeclaration' && node.declaration.type !== 'TSInterfaceDeclaration')
    || (node.type === 'ExportNamedDeclaration' && node.exportKind !== 'type'
      && node.specifiers.some(specifier => specifier.exported.type === 'Identifier'
        ? specifier.exported.name === 'default'
        : specifier.exported.value === 'default')));
}

async function generate(file: FileRef, context: FileContext, settings: GeneratorSettings, parseSync: PluginApi['javascript']['parseSync']): Promise<Artifact[] | undefined> {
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
    id: 'generator:' + context.pack.id + ':' + document.path, pretty: settings.pretty ?? context.pretty ?? false }));
}

export function generator(settings: GeneratorSettings = {}): BuildPlugin {
  return {
    name: 'generator',
    setup(api) {
      api.file({
        include: settings.include ?? '**/*.ts',
        exclude: settings.exclude,
        projectRelative: true,
        requirePackInputs: settings.include !== undefined,
        replaceJson: true,
        cache: settings.cache ? JSON.stringify(['generator-v1', settings]) : undefined,
        schedule: pack => ({
          imports: Object.values(settings.generatedImports ?? {}),
          producesPrefixes: ['generator:' + pack.id + ':'],
        }),
        transform: (file, context) => generate(file, context, settings, api.javascript.parseSync),
      });
    },
  };
}

export default generator;
