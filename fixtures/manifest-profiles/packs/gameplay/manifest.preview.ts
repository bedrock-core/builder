import type { ManifestSource } from '@bedrock-core/builder/manifest';
import testManifest from './manifest.test.json' with { type: 'json' };
import labels from './profile-labels.ts';

export default {
  extends: './manifest.test.json',
  header: { ...testManifest.header, description: labels.preview },
} satisfies ManifestSource;
