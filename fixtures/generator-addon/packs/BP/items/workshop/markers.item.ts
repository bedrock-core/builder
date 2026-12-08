import { MARKERS, markerId } from '../../../../shared/variants.ts';

type Marker = typeof MARKERS[number];

export default [
  (marker: Marker) => `marker_${marker.id}.item.json`,
  (marker: Marker) => ({
    'format_version': '1.21.90',
    'minecraft:item': {
      description: { identifier: markerId(marker.id), menu_category: { category: 'items' } },
      components: {
        'minecraft:icon': { textures: { default: markerId(marker.id) } },
        'minecraft:display_name': { value: marker.name },
      },
    },
  }),
  MARKERS,
];
