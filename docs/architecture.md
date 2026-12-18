# Builder architecture

`@bedrock-core/builder` assembles behavior and resource packs. The core owns manifest resolution, script bundling, build ordering, and publication. Projects use JavaScript or TypeScript configuration for their build workflow. Pack manifests own pack metadata. Builder accepts JSONC and JSON5 for pack files and writes strict JSON into packs.

## Build flow

1. **Resolve the profile.** Read its named pack inputs, load its plugins, and resolve manifest identities, local links, and script entries.
2. **Produce artifacts.** Validate plugin order for each eligible pack, run the planned hooks and finalize pack content before bundling runtime entries.
3. **Publish the outputs.** Stage the packs and any additional directories registered by plugins. Validate the staged packs, then publish the outputs to the destinations selected by the profile. Watch uses the same pipeline and reuses results with verified inputs.

## Pack destinations

Each profile maps pack IDs to an `input` and an `output`. Inputs are project-relative and outputs specify the exact pack directory. Outputs can be absolute or relative to the project. Set `manifest` to select an alternate source and `scripts` to override compiler settings on a pack.

```mts
import { defineConfig } from '@bedrock-core/builder';

defineConfig({
  profiles: {
    test: {
      packs: {
        gameplay: {
          input: 'packs/BP',
          output: '../test-world/behavior_packs/example_bp',
          scripts: { tsconfig: 'tsconfig.test.json', sourcemap: true },
        },
        resources: { input: 'packs/RP', output: '../test-world/resource_packs/example_rp' },
      },
    },
  },
});
```

`build` and `watch` publish to those paths. `plan` reports them without writing packs. Plugins specify exact destinations for additional outputs. Builder writes editor declarations to the project's `.bedrock-core/generated` directory. An existing nonempty pack destination must contain a `manifest.json` with the same pack UUID. Builder stages the configured outputs together and rolls back replacements if publication fails.

Publication locks and staging use the OS temporary directory. For destinations on another filesystem, Builder prepares the replacement and backup beside the destination so it can rename the pack into place.

## Feature ownership

| Package | Responsibility |
| --- | --- |
| `@bedrock-core/builder-generator` | Evaluates templates and emits JSON at the corresponding paths in the output pack. |
| `@bedrock-core/builder-validation` | Checks staged authored and generated documents against Bedrock Types. |
| `@bedrock-core/ui-compiler` | Compiles resource-pack `ui/` screens into JSON UI and attaches registration code to the linked behavior scripts that use them. |
| `@bedrock-core/i18n/builder` | Compiles resource-pack `texts/` into client language files and pack-local script catalogs. Configure `i18n()` before `ui()` for text measurement. |
| `@bedrock-core/guides/builder` | Compiles resource-pack guides and contributes screens and translations. Configure `guides()` before `ui()` when generating screens. |
| `@bedrock-core/server-plugin` | Compiles loot and public APIs for behavior packs. Generates client packages alongside the packs and uses Server Runtime for in-game bindings. |

Asset Maps and Bedrock Types maintain their own data and release inputs.

## Architecture decisions

- [Builder host and plugin scope](adr/0001-builder-host-and-plugin-scope.md)
- [Pack inputs, entries, and artifacts](adr/0002-pack-inputs-entries-and-artifacts.md)
- [Scheduling, reuse, and publication](adr/0003-scheduling-reuse-and-publication.md)
- [Plugin execution and artifact order](adr/0004-plugin-execution.md)
