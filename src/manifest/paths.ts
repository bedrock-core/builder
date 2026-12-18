export const jsonManifestNames = ['manifest.json', 'manifest.jsonc', 'manifest.json5'] as const;
const manifestModuleExtensions = ['ts', 'js', 'mts', 'mjs', 'cts', 'cjs'];
const manifestNames = [...jsonManifestNames, ...manifestModuleExtensions.map(extension => 'manifest.' + extension)];

export const manifestModule = /\.(?:[cm]?ts|[cm]?js)$/i;
const manifestSource = /^manifest(?:\.[^/]+)?\.(?:json[c5]?|[cm]?[jt]s)$/i;

export function isManifestSource(path: string) {
  return manifestSource.test(path);
}

export function selectManifestName(files: readonly string[], pack: string, authored = false) {
  const names = authored ? manifestNames : jsonManifestNames;
  const matches = names.filter(name => files.includes(name));

  if (matches.length > 1) {
    throw new Error('Pack ' + pack + ' has multiple base manifests: ' + matches.join(', '));
  }

  return matches[0];
}
