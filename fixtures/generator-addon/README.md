# Workshop Markers generator fixture

Run from the Builder checkout.

```powershell
npm run bc-builder -- build --config fixtures/generator-addon/config.mts
```

A [shared variant table](shared/variants.ts) drives the [item templates](packs/BP/items/workshop/markers.item.ts), [shapeless recipes](packs/BP/recipes/workshop/markers.recipe.ts), and [resource-pack item atlas](packs/RP/textures/item_texture.json.ts). The item and recipe templates emit one document per variant. The atlas emits one `item_texture.json` with the matching icon keys.
