import { lstat, open, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import type { JsonFormatting } from '@bedrock-core/builder';
import { declaration, evaluateTemplate, formatTemplate, source } from './evaluate.ts';
import type { JsonValue } from './templates.ts';

export interface GeneratedDocument {
  readonly path: string;
  readonly source: string;
  readonly value: JsonValue;
  readonly content: string;
  readonly category?: string;
}

export interface TemplateEvaluation {
  documents: GeneratedDocument[];
  inputs: string[];
  watchFiles: string[];
  cacheable: boolean;
}

export interface GeneratorOptions {
  root: string;
  files: readonly string[];
  dependencyRoot?: string;
  aliases?: Record<string, string>;
  tsconfig?: string;
  pretty?: JsonFormatting | false;
  signal?: AbortSignal;
  validate?: (document: GeneratedDocument) => void | Promise<void>;
  reuse?: (source: string, evaluate: () => Promise<TemplateEvaluation>) => Promise<TemplateEvaluation>;
}

export interface GeneratorResult {
  readonly documents: GeneratedDocument[];
  readonly inputs: string[];
  readonly templates: string[];
}

function inside(root: string, file: string) {
  const name = relative(root, file);

  return name !== '' && name !== '..' && !name.startsWith('..' + sep) && !isAbsolute(name);
}

/** Evaluate trusted templates with the same compiler as the Builder plugin. */
export async function generateTemplates(options: GeneratorOptions): Promise<GeneratorResult> {
  const { signal } = options;

  signal?.throwIfAborted();
  const requested = resolve(options.root);
  const root = await realpath(requested);
  const templates = [...new Set(options.files.map(file => resolve(requested, file)))].sort();
  const inputs = new Set(templates);
  const documents = new Map<string, GeneratedDocument>();
  const { createModuleEvaluator } = await import('@bedrock-core/builder/compiler');
  const evaluateModule = createModuleEvaluator(root, options.dependencyRoot);
  const tsconfig = options.tsconfig === undefined ? undefined : resolve(root, options.tsconfig);

  if (tsconfig) {
    inputs.add(tsconfig);
  }

  for (const file of templates) {
    signal?.throwIfAborted();

    if (!inside(requested, file) || !source.test(file) || declaration.test(file) || !(await lstat(file)).isFile()
      || !inside(root, await realpath(file))) {
      throw new Error('Template must be a TS/JS source file inside its project: ' + file);
    }

    const evaluate = async (): Promise<TemplateEvaluation> => {
      const result = await evaluateTemplate({ absolutePath: file, path: relative(requested, file).split(sep).join('/') },
        evaluateModule, { aliases: options.aliases, tsconfig });
      const generated = result.documents.map(document => ({
        ...document, source: file, path: resolve(root, document.path), content: formatTemplate(document.value, options.pretty),
      }));

      return { documents: generated, inputs: [...result.inputs], watchFiles: [...result.inputs], cacheable: false };
    };

    const result = options.reuse ? await options.reuse(file, evaluate) : await evaluate();

    result.inputs.forEach(path => inputs.add(path));

    for (const document of result.documents) {
      signal?.throwIfAborted();

      if (!inside(root, document.path)) {
        throw new Error('Generator output must be inside the project: ' + document.path);
      }

      await options.validate?.(document);
      documents.set(process.platform === 'win32' ? document.path.toLowerCase() : document.path, document);
    }
  }

  const originals = new Map<string, Buffer | undefined>();

  for (const document of documents.values()) {
    const { path } = document;
    const parent = await realpath(dirname(path));

    if (parent !== root && !inside(root, parent)) {
      throw new Error('Generator output must be inside the project: ' + path);
    }

    try {
      if (!(await lstat(path)).isFile()) {
        throw new Error('Generator output must be a regular JSON file: ' + path);
      }

      originals.set(path, await readFile(path));
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        throw error;
      }

      originals.set(path, undefined);
    }
  }

  const written: string[] = [];

  try {
    for (const { path, content } of documents.values()) {
      signal?.throwIfAborted();
      const handle = await open(path, originals.get(path) === undefined ? 'wx' : 'w');

      written.push(path);

      try {
        await handle.writeFile(content);
      } finally {
        await handle.close();
      }
    }
  } catch (error) {
    for (const path of written.reverse()) {
      const original = originals.get(path);

      if (original === undefined) {
        await rm(path, { force: true });
      } else {
        await writeFile(path, original);
      }
    }

    throw error;
  }

  return { documents: [...documents.values()], inputs: [...inputs], templates };
}
