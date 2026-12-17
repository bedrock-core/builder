import { readFile } from 'node:fs/promises';
import { jsonOutputPath, parseJson } from './json.ts';
import type { LanguageArtifact, PackInfo } from './index.ts';

function entries(text: string) {
  const values = new Map<string, string>();

  for (const line of text.split(/\r?\n/)) {
    const separator = line.indexOf('=');

    if (separator > 0 && !line.trimStart().startsWith('#')) {
      values.set(line.slice(0, separator).trim(), line.slice(separator + 1));
    }
  }

  return values;
}

export class Localizations {
  readonly #replacements = new Map<string, Set<string>>();
  readonly #packs = new Map<string, Map<string, Map<string, string>>>();

  add(artifact: LanguageArtifact) {
    const { pack, locale } = artifact;

    if (!/^[a-z]{2}_[A-Z]{2}$/.test(locale)) {
      throw new Error('Invalid language code for pack ' + pack + ': ' + locale);
    }

    const locales = this.#packs.get(pack) ?? new Map<string, Map<string, string>>();
    const translation = locales.get(locale) ?? new Map<string, string>();

    for (const [key, value] of Object.entries(artifact.entries)) {
      if (!key || /[=\r\n]/.test(key) || typeof value !== 'string' || /[\r\n]/.test(value)) {
        throw new Error('Invalid language entry ' + key + ' in ' + pack + '/' + locale);
      }

      const existing = translation.get(key);

      if (existing !== undefined && existing !== value) {
        throw new Error('Conflicting language entry ' + key + ' in ' + pack + '/' + locale);
      }

      translation.set(key, value);
    }

    const id = pack + '/' + locale;
    const replacements = this.#replacements.get(id) ?? new Set<string>();

    for (const key of artifact.replace ?? []) {
      if (!Object.hasOwn(artifact.entries, key)) {
        throw new Error('Missing replacement language entry ' + key + ' in ' + id);
      }

      replacements.add(key);
    }

    this.#replacements.set(id, replacements);
    locales.set(locale, translation);
    this.#packs.set(pack, locales);
  }

  async files(pack: PackInfo, transformed: ReadonlyMap<string, string> = new Map()): Promise<Map<string, string>> {
    const generated = new Map<string, string>();
    const locales = this.#packs.get(pack.id);

    if (!locales?.size) {
      return generated;
    }

    const sources = new Map(pack.files.map(file => [file.path, file.absolutePath]));

    for (const [locale, translation] of [...locales].sort(([a], [b]) => a.localeCompare(b))) {
      const path = 'texts/' + locale + '.lang';
      const source = sources.get(path);
      const authored = source ? transformed.get(source) ?? await readFile(source, 'utf8') : '';
      const existing = entries(authored);
      const replacements = this.#replacements.get(pack.id + '/' + locale);
      const replaced = new Set<string>();
      const added: string[] = [];

      for (const [key, value] of [...translation].sort(([a], [b]) => a.localeCompare(b))) {
        if (!existing.has(key)) {
          added.push(key + '=' + value);
        } else if (existing.get(key) !== value) {
          if (!replacements?.has(key)) {
            throw new Error('Authored language entry conflicts with generated translation: ' + pack.id + '/' + path + ' ' + key);
          }

          replaced.add(key);
          added.push(key + '=' + value);
        }
      }

      if (added.length || source === undefined) {
        const remaining = replaced.size
          ? authored.split(/\r?\n/).filter((line) => {
              const separator = line.indexOf('=');

              return separator === -1 || !replaced.has(line.slice(0, separator).trim());
            }).join('\n')
          : authored;

        generated.set(path, [remaining.replace(/(?:\r?\n)+$/, ''), ...added].filter(Boolean).join('\n') + '\n');
      }
    }

    const catalog = 'texts/languages.json';
    const catalogs = pack.files.filter(file => jsonOutputPath(file.path) === catalog);

    if (catalogs.length > 1) {
      throw new Error('Pack ' + pack.id + ' has multiple language catalogs');
    }

    const file = catalogs[0];
    const authored = file ? parseJson(await readFile(file.absolutePath), file.absolutePath) : [];

    if (!Array.isArray(authored) || authored.some(locale => typeof locale !== 'string')) {
      throw new Error('Pack ' + pack.id + ' texts/languages.json must be an array of locale codes');
    }

    generated.set(catalog, JSON.stringify([...new Set([...authored, ...[...locales.keys()].sort()])]) + '\n');

    return generated;
  }
}
