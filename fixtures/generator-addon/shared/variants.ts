export const MARKERS = [
  { id: 'oak', name: 'Oak Marker', material: 'minecraft:oak_planks', texture: 'textures/items/stick' },
  { id: 'copper', name: 'Copper Marker', material: 'minecraft:copper_ingot', texture: 'textures/items/copper_ingot' },
] as const;

export const markerId = (id: string) => 'fixture_workshop:marker_' + id;
