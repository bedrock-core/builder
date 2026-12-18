import manifest from '../manifest.json' with { type: 'json' };

export const identity = [
  manifest.namespace,
  manifest.header,
  manifest.dependencies,
];
