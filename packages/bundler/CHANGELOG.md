# @bedrock-core/builder-bundler

## 0.3.0

### Minor Changes

- 62e4639: Compose pinned Mojang asset documents with JSON-only rendering supplements. Validate source and document hashes, preserve native component precedence, and expose build-time asset collection for rendering consumers. Generate schema version 2 asset bundles with native geometry model records and block rendering components.
- 28983c1: Bundle loot tables, named predicates, item modifiers and global loot rules from a behavior pack's JSON and Generator templates. Preserve native Bedrock rolls where possible and register scripted loot through the pack's declared entry point.
  
  Validate entity value comparisons and compile nested alternatives and groups in tables and bonus pools. Preserve native alternatives in supported table formats when Bedrock can resolve the pool. Stage typed loot JSON together with its TypeScript declaration.

### Patch Changes

- 8adcb6e: Keep debug source maps linked to authored and external TypeScript files when packs are exported, including cached builds. Include the generated JavaScript filename for debugger lookup.
  
  Retain generated debug sources in the project cache so their frames remain inspectable after temporary build cleanup.
- 8adcb6e: Expose native Bedrock document types through the `@bedrock-core/bedrock-types` package root. Keep schema preparation, corrections, declaration compilation and distribution builds in the types package. The generator evaluates content templates using published document types.
  
  Provide detailed animations, controller state machines and render controllers. Share client-resource descriptions and scripts between entities and attachables, retaining their document-specific fields and conditional item bindings.
  
  Expose extensible component registries and reuse their maps in native documents. Standardize declaration cleanup, semantic duplicate detection, bounded-array output and interface spacing.
  
  Use extensionless declaration imports and resolve generated definitions in the package's authoring project. Keep vanilla-only block metadata outside the public authoring API.
  
  Run optional Creator Tools validation on the assembled behavior and resource packs and report rule diagnostics with pack paths.
  
  Check final JSON documents against the installed native Bedrock types for the project's target version. Expose the release as `typesVersion` and each checked document as a `category`. Use `typesRoot` to select an explicit types package.
- 62e4639: Collect schema-typed native entity documents, render-only block/item definitions, icon bindings and carried textures into addon asset registries.

## 0.2.0

### Minor Changes

- 930de95: Generate portable checked wrappers for reusable API declaration factories and support recursive plain JSON contracts.
- 930de95: Own addon namespaces and metadata in authored manifests, resolve native addon dependencies, prepare pack artwork and client display aliases, and expose an authored-manifest editor schema.
  
  Generate typed clients from public addon package exports and bind provider APIs in their owning behavior packs without evaluating or bundling provider implementations in consumers.
- 930de95: Require script manifest entries to name their authored source files and publish TypeScript entries as JavaScript paths. Report missing sources and conflicting outputs in build diagnostics.
  
  Configure content schema validation as strict, warn, or skip while retaining manifest and JSON syntax checks. Validate sound definitions with bare paths and named sound objects.
- 930de95: Generate native component, inventory and value contracts from public SDK types. Trace eligible provider and dependency lookups with native TypeScript analysis and preserve tracing requirements in portable API packages.
- 930de95: Require Node.js 26.13.0 or newer for Builder packages, the CLI, and new projects.
  
  Use TypeScript 7.1 for Builder's source analysis, declaration emission, and release compilation. New script and full projects use TypeScript 7.1 for typechecking and retain a compatible compiler for ESLint.
- 930de95: Generate API object metadata for explicit registration and project writable sources into read-only consumer declarations.
- 930de95: Recognize standard JavaScript collections, structured built-ins and big integers in checked addon API signatures. Generate nested native-reference, callback and value-class adapters for map keys, collection values, state and signals while keeping provider implementations outside consumer bundles.

### Patch Changes

- Updated dependencies [930de95]
- Updated dependencies [930de95]
- Updated dependencies [930de95]
- Updated dependencies [930de95]
- Updated dependencies [930de95]
  - @bedrock-core/builder-plugin@0.2.0
  - @bedrock-core/builder-manifest@0.2.0

## 0.1.0

### Minor Changes

- 09203ce: Resolve profile-selected pack graphs and module selectors, route feature output through
  declared local resource dependencies, and generate shared project metadata for manifests
  and authored content. Native manifests inherit project defaults and preserve
  authored pack and module identities. Client translation output requires a
  linked local resource pack; runtime-only translations select `client: false`.
  
  Discover locales inside each owner pack, reserve them from template generation and
  omit build sources from publication after consumers finish. Generate distinct per-pack
  runtime imports and declarations, and compose independent language sections in shared
  resource destinations with conflict diagnostics.
- 09203ce: Expose package-owned `./plugin` entrypoints through the shared build context and
  plugin contracts. Declare public export paths explicitly and keep implementation
  helpers private. Bundler extensions contribute compiler plugins, virtual modules,
  resolution settings and tracked inputs with conservative cache reuse. Standalone
  packages load using their own declared dependencies.

### Patch Changes

- 59ca6b9: Bundle JavaScript helper packages such as `@minecraft/vanilla-data`, `@minecraft/math` and `@minecraft/common` into script output. Retain native Minecraft server API imports for the engine.
- 9dfba7a: Keep bundled TypeScript artifacts available through artifact validation and omit their source files from exported packs.
- Updated dependencies [9ff3921]
- Updated dependencies [878fe82]
- Updated dependencies [59ca6b9]
- Updated dependencies [09203ce]
- Updated dependencies [583575b]
- Updated dependencies [59ca6b9]
- Updated dependencies [09203ce]
  - @bedrock-core/builder-plugin@0.1.0
  - @bedrock-core/builder-manifest@0.1.0
