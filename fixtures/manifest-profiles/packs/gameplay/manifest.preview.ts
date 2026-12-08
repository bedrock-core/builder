import type { ManifestSource } from '@bedrock-core/builder/manifest';
import labels from './profile-labels.ts';

export default {
  extends: './manifest.test.json',
  header: { description: labels.preview },
} satisfies ManifestSource;
