import { MARKERS, markerId } from '../../../../shared/variants.ts';

type Marker = typeof MARKERS[number];

export default [
  (marker: Marker) => `marker_${marker.id}.recipe.json`,
  (marker: Marker) => ({
    'format_version': '1.21.0',
    'minecraft:recipe_shapeless': {
      description: { identifier: markerId(marker.id) },
      tags: ['crafting_table'],
      ingredients: [{ item: marker.material }, { item: 'minecraft:paper' }],
      result: { item: markerId(marker.id) },
      unlock: [{ item: marker.material }],
    },
  }),
  MARKERS,
];
