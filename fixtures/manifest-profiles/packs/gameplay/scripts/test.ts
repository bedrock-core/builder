import manifest from '../manifest.json' with { type: 'json' };

export const identity = [
  manifest.namespace,
  manifest.header,
  manifest.optionalDependencies[0].namespace,
];
