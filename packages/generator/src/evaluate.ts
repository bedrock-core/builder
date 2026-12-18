import { basename, extname, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FileRef, JsonFormatting, ModuleEvaluationOptions } from '@bedrock-core/builder';
import { templateCategory } from './category.ts';
import type { JsonValue, ManyTemplate } from './templates.ts';

export const declaration = /\.d\.(?:ts|mts|cts)$/;
export const source = /\.(?:ts|js|mts|cts|mjs|cjs)$/;

const helpers = fileURLToPath(new URL(import.meta.url.endsWith('.ts') ? './templates.ts' : './templates.js', import.meta.url)).replaceAll('\\', '/');

function portableBasename(name: unknown, file: string): string {
  if (typeof name !== 'string' || !name.trim() || name === '.' || name === '..'
    || /[/\\<>:"|?*]/.test(name) || [...name].some(character => character.charCodeAt(0) < 32) || /[. ]$/.test(name)
    || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) {
    throw new Error('Template filename must be a portable basename: ' + String(name) + ' in ' + file);
  }

  return name.endsWith('.json') ? name : name + '.json';
}

export interface TemplateDocument { path: string; value: JsonValue; category?: string }

export async function evaluateTemplate(file: FileRef, evaluate: (file: FileRef, options: ModuleEvaluationOptions)
=> Promise<{ value: unknown; inputs: readonly string[] }>, options: Pick<ModuleEvaluationOptions, 'aliases' | 'tsconfig' | 'generatedImports'>) {
  const evaluation = await evaluate(file, {
    ...options,
    inject: { defineTemplate: [helpers, 'defineTemplate'], defineMany: [helpers, 'defineMany'] },
    aliases: { ...options.aliases, '@bedrock-core/builder-generator': helpers, '@bedrock-core/builder-generator/templates': helpers, '@bedrock-core/builder/generator/templates': helpers },
  });

  let value = await evaluation.value;
  const defaultCategory = templateCategory(value);

  if (typeof value === 'function') {
    value = await value();
  }

  const category = templateCategory(value) ?? defaultCategory;
  const documents: TemplateDocument[] = [];

  const document = (name: unknown, data: unknown, kind?: string) => {
    const path = posix.join(posix.dirname(file.path), portableBasename(name, file.path));
    const text = JSON.stringify(data);

    if (text === undefined) {
      throw new Error('Template does not produce JSON output: ' + file.path);
    }

    documents.push({
      path, value: JSON.parse(text) as JsonValue, category: kind ?? templateCategory(data),
    });
  };

  if (Array.isArray(value) && (typeof value[0] === 'function' || typeof value[1] === 'function')) {
    if (value.length !== 3 || typeof value[0] !== 'function' || typeof value[1] !== 'function' || !Array.isArray(value[2])) {
      throw new Error('Invalid default export array: expected [nameFn, dataFn, items] in ' + file.path);
    }

    const [name, data, items] = value as unknown as ManyTemplate<unknown>;

    for (const [index, item] of items.entries()) {
      document(await name(item, index), await data(item, index), category);
    }
  } else {
    document(basename(file.path, extname(file.path)), value, category);
  }

  return { documents, inputs: evaluation.inputs };
}

export function formatTemplate(value: JsonValue, pretty?: JsonFormatting | false): string {
  const tab = pretty && pretty.indent === 'tab';
  const size = pretty ? Math.max(1, Math.trunc(pretty.size ?? (tab ? 1 : 2))) : 0;
  const indent = pretty ? (tab ? '\t' : ' ').repeat(size) : undefined;

  return JSON.stringify(value, null, indent) + (pretty ? '\n' : '');
}
