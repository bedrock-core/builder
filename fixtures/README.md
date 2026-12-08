# Builder fixtures

Build a fixture with `yarn bc-builder build --config fixtures/<name>/config.mts`.
Its output directory is relative to that fixture. Builder's integration tests
copy the fixtures to temporary directories before running builds.

| Fixture | Coverage |
| --- | --- |
| `basic` | Pack discovery, script entry points, custom hooks, and output ownership. |
| `manifest-profiles` | Profile manifests, relative inheritance, dependencies, and artwork. |
| `json-compat` | JSONC and JSON5 pack files and strict JSON output. |
| `generator`, `generator-addon` | JSON templates and related BP and RP assets. |
| `generated-imports`, `module-artifacts` | Generated import dependencies and files emitted from module transforms. |
| `incremental` | Cache reuse, input changes, and watch recovery. |
| `validation` | Content validation and rollback. |
| `basic-ui`, `library-ui`, `guides`, `i18n`, `server-loot` | Integration with feature plugins. |
| `acceptance` | The separate Minecraft acceptance project. |
