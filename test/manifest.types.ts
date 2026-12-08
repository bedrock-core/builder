import type { ManifestSource } from '@bedrock-core/builder/manifest';

const base = {
  format_version: 3,
  header: {
    name: 'Field Guide',
    description: 'Trail information',
    uuid: 'a08112e3-a974-4afe-b006-6afc6110fe59',
    version: '1.0.0',
    min_engine_version: '1.26.50',
  },
  modules: [{ type: 'script', uuid: '2fe93c3d-6a50-41bf-843e-74c460936dea', language: 'javascript', entry: 'scripts/main.ts' }],
  dependencies: [{ namespace: 'library' }],
} satisfies ManifestSource;

// @ts-expect-error A base manifest must supply its pack identity.
void ({ ...base, header: { description: 'Preview' } } satisfies ManifestSource);
// @ts-expect-error The description is a string even when the remaining header is inherited.
void ({ extends: './manifest.json', header: { description: 42 } } satisfies ManifestSource);
// @ts-expect-error Module arrays replace the parent's array, so each replacement needs its own UUID.
void ({ extends: './manifest.json', modules: [{ type: 'resources' }] } satisfies ManifestSource);
