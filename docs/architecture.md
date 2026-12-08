# Builder architecture

`@bedrock-core/builder` assembles behavior and resource packs. The core owns manifest resolution, script bundling, build ordering, and publication. Projects use JavaScript or TypeScript configuration for their build workflow. Pack manifests own pack metadata. Builder accepts JSONC and JSON5 for pack files and writes strict JSON into packs.

## Build flow

1. **Resolve the project.** Read the selected profile, discover packs, and resolve manifest identities, local links, and script entries.
2. **Produce artifacts.** Register work for eligible packs, run file jobs in dependency order, and finalize pack content before bundling runtime entries.
3. **Publish the outputs.** Stage the packs and any additional output directories registered by plugins. Validate the packs and commit one complete snapshot. Watch uses the same pipeline and reuses results with verified inputs.

## Feature ownership

| Package | Responsibility |
| --- | --- |
| `@bedrock-core/builder-generator` | Evaluates templates and emits JSON at the corresponding paths in the output pack. |
| `@bedrock-core/builder-validation` | Checks staged authored and generated documents against Bedrock Types. |
| `@bedrock-core/ui-compiler` | Compiles resource-pack `ui/` screens into JSON UI and attaches registration code to the linked behavior scripts that use them. |
| `@bedrock-core/i18n/builder` | Compiles resource-pack `texts/` into client language files and pack-local script catalogs, applying library overrides per consuming pack. UI activates this plugin and uses its translations for measurement. |
| `@bedrock-core/guides/builder` | Compiles behavior-pack guides and contributes screens and translations to a linked resource pack. |
| `@bedrock-core/server-plugin` | Compiles loot and public APIs for behavior packs. Generates client packages alongside the packs and uses Server Runtime for in-game bindings. |

Asset Maps and Bedrock Types maintain their own data and release inputs.

## Architecture decisions

- [Builder host and plugin scope](adr/0001-builder-host-and-plugin-scope.md)
- [Pack inputs, entries, and artifacts](adr/0002-pack-inputs-entries-and-artifacts.md)
- [Scheduling, reuse, and publication](adr/0003-scheduling-reuse-and-publication.md)
