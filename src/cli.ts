#!/usr/bin/env node
import { parseArgs } from 'node:util';

const usage = 'bc-builder <plan|build|watch> [--config <path>] [--profile <name>] [--no-cache]';

try {
  const args = parseArgs({
    options: {
      'config': { type: 'string' },
      'profile': { type: 'string' },
      'no-cache': { type: 'boolean' },
      'help': { type: 'boolean', short: 'h' },
    },
    allowPositionals: true,
  });
  const [command = 'build'] = args.positionals;
  const { config, profile } = args.values;
  const options = { config, profile, cache: !args.values['no-cache'] };

  if (args.values.help) {
    console.log(usage);
  } else if (args.positionals.length > 1) {
    throw new Error(usage);
  } else if (command === 'watch') {
    const { watchBuild } = await import('./watch.ts');

    await watchBuild(options, event => console.log(JSON.stringify(event)));
  } else if (command === 'plan' || command === 'build') {
    const { build, plan } = await import('./build.ts');

    console.log(JSON.stringify(await (command === 'plan' ? plan : build)(options), null, 2));
  } else {
    throw new Error(usage);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
