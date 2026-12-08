import { MARKERS, markerId } from '../../../shared/variants.ts';

export default {
  resource_pack_name: 'fixture_workshop',
  texture_name: 'atlas.items',
  texture_data: Object.fromEntries(MARKERS.map(marker => [markerId(marker.id), { textures: marker.texture }])),
};
