import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { setupProject } from '@bedrock-core/builder/testing';

export { cli, run } from '@bedrock-core/builder/testing';

type Fixture = 'acceptance' | 'basic' | 'manifest-profiles' | 'generator' | 'generator-addon' | 'generated-imports' | 'incremental' | 'validation' | 'json-compat' | 'module-artifacts' | 'pack-scripts';

export function setup(t: TestContext, fixture: Fixture = 'basic') {
  const builder = fileURLToPath(new URL('../', import.meta.url));

  return setupProject(t, join(builder, 'fixtures', fixture), {
    '@bedrock-core/builder': builder,
    '@bedrock-core/builder-generator': join(builder, 'packages/generator'),
    '@bedrock-core/builder-validation': join(builder, 'packages/validation'),
    'rolldown': join(builder, 'node_modules/rolldown'),
  });
}
