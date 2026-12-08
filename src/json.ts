import { native } from './native.ts';

export const jsonExtension = /\.(?:json|jsonc|json5)$/i;

export function parseJson<T = unknown>(source: string | Buffer, path: string): T {
  const contents = typeof source === 'string' ? Buffer.from(source) : source;

  return JSON.parse(native.normalizeJson(contents, path)) as T;
}

export function jsonOutputPath(path: string) {
  return path.replace(/\.json[c5]$/i, '.json');
}
