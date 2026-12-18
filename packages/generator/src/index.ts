export { generator as default, generator, type GeneratorSettings } from './plugin.ts';
export { generateTemplates } from './standalone.ts';
export type { GeneratedDocument, GeneratorOptions, GeneratorResult, TemplateEvaluation } from './standalone.ts';

export { defineTemplate, defineMany } from './templates.ts';
export type { JsonValue, ManyTemplate, TemplateData, TemplateName } from './templates.ts';
