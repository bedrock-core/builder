# 0004. Plugin execution and artifact order

## Configure the workflow

Import each plugin and place it in the profile's `plugins` array. The array defines the order for every pack. For example, `[i18n(), guides(), ui()]` lets UI consume translation data and guide screens.

Builder checks plugin requirements separately for each eligible pack. The names in `requires.before` must appear earlier in the array and those in `requires.after` must appear later. A requirement needs exactly one matching instance on that pack. The planner reports errors without loading or moving plugins.

## Select packs and files

```ts
import { definePlugin } from '@bedrock-core/builder';

export default definePlugin({
  name: 'guide-index',
  filter: { kind: 'resource' },
  buildPack: {
    filter: { id: { include: 'guides/**/*.md', exclude: 'guides/drafts/**' } },
    handler(pack) {
      return [{
        kind: 'json',
        pack: pack.id,
        path: 'guide-index.json',
        value: this.files.map(file => file.path),
      }];
    },
  },
});
```

A plugin filter selects the packs for all its hooks. A plugin-level `id` requires at least one matching file in the pack. A hook filter narrows that hook's work. Use `when(pack)` for additional synchronous checks such as a manifest namespace. File IDs use pack-relative paths with forward slashes. Rust matches globs and simple regular expressions. JavaScript handles patterns with flags, lookarounds and other engine-specific semantics. Exclusions win.

`buildPack` receives the matched sources once per eligible pack. An ID filter with no matches skips the hook. Omit the ID filter for an artifact-only consumer. Call `this.consume(paths)` to omit source files from the copied output.

## Dispatch hooks

Use a method, a handler object, or an array of either. Each hook runs in `pre`, normal, then `post` order. Omitted order and `null` are equivalent. Ties follow plugin order and then declaration order. All handlers can return promises. Parallel phases start in order up to the concurrency limit and settle before the next phase. Sequential transforms receive the previous result. A nullish transform result preserves the input.

| Stage | Hook | Dispatch | Contract |
| --- | --- | --- | --- |
| Configuration | `configResolved` | Parallel | Inspect packs and links. Optionally return hooks scoped to this build. |
| Build | `buildStart` | Parallel | Initialize per-build state after a valid plan. |
| Build | `transformFile` | Sequential per file | Transform authored pack file contents. Preserve the file's identity. |
| Build | `buildPack` | Sequential per pack | Read matching sources, consume inputs and return artifacts. |
| Build | `finalize` | Sequential per pack | Finish pack data and virtual modules before bundling runtime entries. |
| Build | `buildEnd` | Parallel | Observe build success or failure after runtime compilation settles. |
| Output | `generatePack` | Sequential per pack | Edit the assembled output, including emitted scripts, language files and copied assets. |
| Output | `validatePack` | Parallel | Inspect a frozen staged pack. |
| Output | `validatePackSet` | Parallel | Check relationships across the frozen staged packs. |
| Output | `writePack` | Parallel | Observe published outputs only after the whole snapshot commits. |
| Cleanup | `closeBuilder` | Parallel | Release resources when the plan or build ends, including failure. |

Planning runs `configResolved` and cleanup. Hooks returned by a resolver follow that plugin's static hooks in the same order group. Watch starts a fresh lifecycle for each generation. `buildEnd` runs once for a started build. Generation and validation errors stop publication. A failed `writePack` reports that the outputs have already been published.

`transformFile` works on UTF-8 sources in memory. Manifests and script entries have dedicated loaders. `generatePack` sees assembled outputs and can read, emit, replace or remove files with one claim per path. Builder seals the snapshot for validation and checks for changes before publication. Additional directories declared with `outputDirectory` share the pack transaction.

## Compile modules

Builder passes `resolveId`, `load` and `transform` to Rolldown alongside embedded `rolldown` plugins. Resolution and loading stop at the first non-nullish result. Transforms run sequentially. The transform context exposes the pack, input tracking and pack-file emission. Host import checks and generated modules take priority.

Select `filter.target` as `runtime` (default) or `build-time`. The latter runs when a build hook evaluates code. Use `includeLinked` to include directly linked packs before applying the hook's pack filter. Rolldown handles module ID filters and the additional `code` and `moduleType` filters for transforms.

## Exchange artifacts

Declare artifact IDs on `buildPack.artifacts` directly or with a synchronous function of the pack.

| Declaration | Meaning |
| --- | --- |
| `produces` | Reserve exact artifact IDs. |
| `producesPrefixes` | Reserve namespaces for IDs discovered during execution. |
| `requires` | Require an earlier producer and a value before invoking the consumer. |
| `imports` | Allow absence. If a producer exists, it must be earlier. |
| `importPrefixes` | Collect all matching contributions, including dynamic IDs. Zero matches is valid. |

Rust checks ownership and dependency order across the plan. Hook priority cannot move a consumer ahead of its producer. Builder applies results in plan order and tracks imported values and collection membership for cache reuse. Use `bc-builder plan` to inspect plugin positions, selected files, execution batches and artifact edges.
