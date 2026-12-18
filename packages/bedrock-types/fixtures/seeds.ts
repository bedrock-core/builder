/** Pinned sample paths cover public document types with representative vanilla files. */
export const samples = [
  'resource_pack/animation_controllers/allay.animation_controllers.json',
  'resource_pack/animations/allay.animation.json',
  'resource_pack/attachables/bow.json',
  'behavior_pack/shapes/anvil.json',
  'resource_pack/atmospherics/atmospherics.json',
  'resource_pack/color_grading/color_grading.json',
  'resource_pack/lighting/cold_lighting.json',
  'resource_pack/water/water.json',
  'resource_pack/entity/allay.entity.json',
  'behavior_pack/spawn_rules/armadillo.json',
  'resource_pack/fogs/bamboo_jungle_fog_setting.json',
  'behavior_pack/trading/armorer_trades.json',
  'resource_pack/models/blocks/straw_bed_foot.geo.json',
  'resource_pack/render_controllers/allay.render_controllers.json',
  'resource_pack/sounds/music_definitions.json',
  'resource_pack/blocks.json',
  'resource_pack/textures/flipbook_textures.json',
  'resource_pack/textures/item_texture.json',
  'resource_pack/textures/texture_list.json',
  'resource_pack/textures/terrain_texture.json',
  'resource_pack/textures/blocks/acacia_shelf.texture_set.json',
  'behavior_pack/biomes/bamboo_jungle.biome.json',
  'resource_pack/biomes/bamboo_jungle.client_biome.json',
] as const;

export type PackKind = 'behavior' | 'resource';

export interface Seed {
  kind: PackKind;
  file: string;
  document: unknown;
}

export function authored(engine: string): Seed[] {
  const bp = (file: string, document: unknown): Seed => ({ kind: 'behavior', file, document });
  const rp = (file: string, document: unknown): Seed => ({ kind: 'resource', file, document });
  const version = { format_version: engine };

  return [
    bp('blocks/counter.json', {
      ...version,
      'minecraft:block': {
        description: { identifier: 'types_fixture:counter', states: { 'types_fixture:level': [0, 1, 2] } },
        components: { 'minecraft:friction': 0.5 },
      },
    }),
    bp('items/token.json', {
      ...version,
      'minecraft:item': {
        description: { identifier: 'types_fixture:token' },
        components: { 'minecraft:max_stack_size': 16 },
      },
    }),
    bp('entities/critter.json', {
      ...version,
      'minecraft:entity': {
        description: {
          identifier: 'types_fixture:critter', is_spawnable: true, is_summonable: true,
          properties: { 'types_fixture:ready': { type: 'bool', default: false } },
        },
        components: { 'minecraft:health': { value: 8, max: 8 } },
        events: { 'types_fixture:setup': { sequence: [{ set_property: { 'types_fixture:ready': true } }] } },
      },
    }),
    bp('recipes/token.json', {
      ...version,
      'minecraft:recipe_shapeless': {
        description: { identifier: 'types_fixture:token' }, tags: ['crafting_table'],
        ingredients: [{ item: 'minecraft:stick' }], result: { item: 'types_fixture:token', count: 2 },
      },
    }),
    bp('loot_tables/token.json', {
      pools: [{ rolls: { min: 1, max: 2 }, entries: [{ type: 'item', name: 'types_fixture:token', weight: 1 }] }],
    }),
    bp('animations/idle.json', {
      format_version: '1.8.0', animations: { 'animation.types_fixture.idle': { loop: true, animation_length: 1 } },
    }),
    bp('animation_controllers/idle.json', {
      format_version: '1.10.0', animation_controllers: {
        'controller.animation.types_fixture.idle': {
          initial_state: 'default', states: { default: { animations: ['idle'], transitions: [{ resting: 'query.is_on_ground' }] }, resting: {} },
        },
      },
    }),
    rp('block_culling/counter.json', {
      ...version, 'minecraft:block_culling_rules': { description: { identifier: 'types_fixture:counter' }, rules: [] },
    }),
    bp('cameras/presets/overview.json', {
      ...version, 'minecraft:camera_preset': { identifier: 'types_fixture:overview', inherit_from: 'minecraft:free', view_offset: [0, 1] },
    }),
    rp('pbr/settings.json', { ...version, 'minecraft:pbr_fallback_settings': { blocks: { global_metalness_emissive_roughness: [0, 0, 1] } } }),
    rp('point_lights/settings.json', { ...version, 'minecraft:point_light_settings': { colors: [1, 1, 1] } }),
    rp('shadows/settings.json', { ...version, 'minecraft:shadow_settings': { texel_size: 1 } }),
    bp('item_catalog/crafting_item_catalog.json', {
      ...version, 'minecraft:crafting_items_catalog': {
        categories: [{ category_name: 'items', groups: [{ items: ['types_fixture:token'] }] }],
      },
    }),
    rp('sounds/sound_definitions.json', {
      format_version: '1.14.0', sound_definitions: {
        'types_fixture:notice': { category: 'neutral', sounds: [{ name: 'sounds/random/pop', volume: [0.8, 1] }] },
      },
    }),
    rp('sounds.json', { individual_event_sounds: { events: { 'types_fixture:notice': { sound: 'types_fixture:notice', pitch: [0.9, 1.1] } } } }),
    bp('sounds/server_sound_definitions.json', {
      'minecraft:server_sound_definitions': [{ sound_event_name: 'types_fixture:notice', duration_info: { mode: 'game_time', seconds: 1 } }],
    }),
    bp('dimensions/empty.json', {
      ...version, 'minecraft:dimension': {
        description: { identifier: 'types_fixture:empty' },
        components: { 'minecraft:generation': { generator_type: 'void' }, 'minecraft:dimension_height': { min_y: 0, height_range: 128 } },
      },
    }),
    bp('features/flower.json', {
      ...version, 'minecraft:single_block_feature': {
        description: { identifier: 'types_fixture:flower' }, places_block: 'minecraft:poppy', enforce_placement_rules: true, enforce_survivability_rules: true,
      },
    }),
    bp('feature_rules/flowers.json', {
      ...version, 'minecraft:feature_rules': {
        description: { identifier: 'types_fixture:flowers', places_feature: 'types_fixture:flower' },
        conditions: { 'placement_pass': 'surface_pass', 'minecraft:biome_filter': { all_of: [{ test: 'has_biome_tag', value: 'forest' }] } },
        distribution: { x: 0, y: 0, z: 0, iterations: 1 },
      },
    }),
    bp('worldgen/jigsaw_structures/site.json', {
      ...version, 'minecraft:jigsaw': {
        description: { identifier: 'types_fixture:site' }, start_pool: 'types_fixture:sites', step: 'surface_structures',
        start_height: { type: 'constant', value: { absolute: 64 } }, max_depth: 1,
      },
    }),
    bp('worldgen/processors/site.json', {
      ...version, 'minecraft:processor_list': {
        description: { identifier: 'types_fixture:site' }, processors: [{
          processor_type: 'minecraft:capped', limit: { type: 'uniform', min_inclusive: 1, max_inclusive: 3 },
          delegate: { processor_type: 'minecraft:rule', rules: [{ output_state: 'minecraft:stone' }] },
        }],
      },
    }),
    bp('worldgen/structure_sets/sites.json', {
      ...version, 'minecraft:structure_set': {
        description: { identifier: 'types_fixture:sites' }, structures: [{ structure: 'types_fixture:site', weight: 1 }],
        placement: { type: 'minecraft:random_spread', salt: 15129, spacing: 20, separation: 10, spread_type: 'linear' },
      },
    }),
    bp('worldgen/template_pools/sites.json', {
      ...version, 'minecraft:template_pool': {
        description: { identifier: 'types_fixture:sites' }, elements: [{ weight: 1, element: { element_type: 'minecraft:empty_pool_element' } }],
      },
    }),
  ];
}
