## Compatibility fixtures

Run the generated corpus against the selected release's declarations and Minecraft Creator Tools.
Omit `--version` to use the workspace package version.

```sh
yarn workspace @bedrock-core/bedrock-types fixtures --version 26.60.5
```

Each public `DocumentTypes` category has a control from the pinned Mojang sample archive or a small authored document.
The runner walks objects and arrays to generate single-field replacements and removals, including nested fields.
`--variants` changes the number of replacements per control from the default of eight.
The curated cases assert outcomes for required fields, block-state limits, nested loot and entity fields, and the engine's format version.
Other mutations record the observed outcomes. Creator Tools findings carry their rule IDs, and a malformed document that prevents Creator Tools from reporting is recorded as `no-report`.

The packs and `report.json` are written under the package's gitignored `fixtures/generated/` directory.
The report includes the release pins, the JSON pointer for each change, TypeScript diagnostics, and any BDS result.
It keeps every Creator Tools error and counts warnings and recommendations by rule with up to three examples per rule.
Use `--report <file>` to copy the report to an artifact directory.

To run the native checks, pass the path to the `bc-bds` CLI and an exact server build.
Use `--bds-cache <directory> --offline` to reuse an existing BDS Runner cache.

```sh
yarn workspace @bedrock-core/bedrock-types fixtures --version 26.60.5 \
  --bds-runner /path/to/bin/bc-bds.mjs --bds-version 1.26.60.30 \
  --bds-channel stable --server-api 2.11.0
```

The GameTests load the generated block, item, entity, and loot table and assert their observed behavior.
The server log must also reject the fixture block with a missing identifier.
Client rendering requires a separate Minecraft client check. [Minecraft GameTest documentation](https://learn.microsoft.com/en-us/minecraft/creator/documents/gametestbuildyourfirstgametest?view=minecraft-bedrock-stable)

The Minecraft package update workflow checks the corpus before packing a release.
It also runs the native checks when the compatibility matrix provides a matching server build.
