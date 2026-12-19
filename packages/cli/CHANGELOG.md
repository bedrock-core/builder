# @bedrock-core/cli

## 0.13.3

### Patch Changes

- fee3e31: Generate projects with Builder 1.0.0-beta.2. The full starter uses Config `^0.6.2`, UI and UI Runtime 0.17.1, Navigation 0.16.1 and UI Compiler 0.5.1 with the shared 1.17.0 resource pack.

## 0.13.2

### Patch Changes

- 1fc571a: Declare each starter profile directly in `config.mts`. The full starter registers a schema from `scripts/settings.ts` with `registerConfig()`, enables the Config plugin and imports screens and translations from the resource pack.

## 0.13.1

### Patch Changes

- 8adcb6e: Include native BDS profiling commands and a VS Code Minecraft debugger task in full and script starters, with source maps and the generated script module identity configured.

## 0.13.0

### Minor Changes

- 930de95: Discover authored screens in behavior-pack `ui/` directories, reserve their helpers from content generation and omit UI sources from exported packs. Continue compiling screens under `scripts/` through the same pipeline.
  
  Scaffold UI sources directly in `packs/BP/ui/` with matching runtime imports and TypeScript includes. Match the starter's exact UI dependency to its shared render-pack requirement.
  
  Keep the shared translation instance in `packs/BP/i18n/index.ts` and exclude runtime index modules from locale compilation and detection.
- 930de95: Own addon namespaces and metadata in authored manifests, resolve native addon dependencies, prepare pack artwork and client display aliases, and expose an authored-manifest editor schema.
  
  Generate typed clients from public addon package exports and bind provider APIs in their owning behavior packs without evaluating or bundling provider implementations in consumers.
- 930de95: Require Node.js 26.13.0 or newer for Builder packages, the CLI, and new projects.
  
  Use TypeScript 7.1 for Builder's source analysis, declaration emission, and release compilation. New script and full projects use TypeScript 7.1 for typechecking and retain a compatible compiler for ESLint.
- 09ade29: Configure full addon starters with the @bedrock-core hook lint preset and its tooling peers. Script and resource starters use the shared lint configuration independently of UI tooling.
  
  Select the shared resource-pack download from its manifest dependency so unchanged UI patches reuse the compatible asset release.

### Patch Changes

- 930de95: Use hosted beta schema URLs for starter projects, pack manifests and BDS runner options. Server-specific properties can use the runner's generated local schema.
- 930de95: Use the matching registry dependencies in generated addon projects.
- 930de95: Install the styling and UI runtime peers required by Guides in the full starter.
- 930de95: Synchronize the starter's Observable dependency with its owning package version.

## 0.12.1

### Patch Changes

- Generate projects with the coordinated Builder, UI, navigation and application versions and their matching shared resource pack.

## 0.12.0

### Minor Changes

- 09203ce: Scaffold full, plain script and resource-only projects with `bc-builder` commands,
  named packs and build, watch and GameTest profiles. Define display metadata and
  the build namespace in configuration, inherit manifest defaults and declare runtime
  registration explicitly in each script pack. Full starters keep
  translations and guides in the owning behavior pack and link resource output through native
  dependencies. Pin the UI toolkit and its render-pack dependency together, including
  the modules resource-pack description in both behavior manifests.
- 9ff3921: Require an explicit build namespace and keep runtime creator, pack and version
  declarations in each script pack's registration. The generated project module
  provides shared display and package metadata for authored content.
- 9ff3921: Compile guides from each owner pack, with separate generated manifests, typed imports
  and language contributions routed to declared local resource dependencies. Reserve
  guide inputs from template generation and omit them from published packs. Preserve
  independent language sections and reject conflicting keys in shared destinations.
  Keep CLI guide samples inside the behavior pack and resolve builder guide paths
  relative to their owner. Standalone compilation resolves paths from the supplied root.
- 59ca6b9: Include pinned BDS runner configuration and commands for headless tests and pack optimization. Provide a behavior-only scripting starter with GameTests and a resource-only starter with optimization commands.
  
  Write optimized distribution packs to dist/ and omit addon product metadata from resource-only starters.

### Patch Changes

- 5922b1b: Expose the builder executable as `bc-builder` and use it in generated project scripts.
- c0ffcd9: Exclude configured project paths from staging and watch mode, and reuse validated cache values without an additional JSON round trip.
- 07b101b: Pin starter projects to the matching runtime libraries and shared UI resource pack.
- 2a9f1e8: Use `pack.name`, `pack.description` and `pack.creator` for localized pack display text, generated metadata defaults and starter templates.
- 878fe82: Scaffold Home and Plan in one static stack with local forward and Back links.
- 878fe82: Generate the full starter with a typed static stack, local page links and a published native-form alias. Pin the navigation dependency alongside the UI package.

## 0.11.1

### Patch Changes

- [`49006bc`](https://github.com/bedrock-core/ui/commit/49006bcefc0b5ab4fc2d09b92f10201af3b33977) Thanks [@drav0011](https://github.com/drav0011)! - Fix generated projects' package-safe Yarn configuration, metadata escaping, render-pack selection, starter GameTest structure, lockfile linting, and positional project-name validation. Let users install with Yarn Berry or pnpm through a one-time Corepack enable, install with npm, or use another manager after skipping installation.

## 0.11.0

### Minor Changes

- [`b8577f6`](https://github.com/bedrock-core/ui/commit/b8577f6d2b3205c97400329cad1a157af833ed70) Thanks [@drav0011](https://github.com/drav0011)! - Scaffolded addons now come with a GameTest build profile. `yarn build:test` and `yarn watch:test` run the new `build-test` / `test` Regolith profiles, which bundle `packs/BP/scripts/gametest.ts` through `tsconfig.test.json` and export against `packs/BP/manifest.test.json` — the only manifest that declares the beta `@minecraft/server-gametest` module. An example suite in `packs/BP/scripts/tests/` runs with `/gametest runset example`.

  The release path is untouched: `main.ts` never imports the test entry, so `yarn build` and `yarn watch` still produce a pack with no beta modules in its manifest. Every profile now runs the new `manifest` filter (`manifest` 2.0.0) first so each one picks its own manifest variant, and the template moves to `bundler` 1.2.0, which reads the tsconfig its settings name.

## 0.10.3

### Patch Changes

- [`f7f36a1`](https://github.com/bedrock-core/ui/commit/f7f36a1979424a68f8bac69bfa8abe75c519197b) Thanks [@drav0011](https://github.com/drav0011)! - The scaffolded pack manifests name themselves with the vanilla `pack.name` / `pack.description` keys instead of the addon's `meta.*` i18n keys — Minecraft's pack list only resolves those two keys, so the `meta.*` headers showed as raw key strings. The i18n filter already emits `pack.name` / `pack.description` into each pack's `texts/<locale>.lang` from the one `meta.*` declaration in `packs/data/i18n/`, so the manifests now point at what the filter actually writes.

## 0.10.2

### Patch Changes

- [`55eaa7f`](https://github.com/bedrock-core/ui/commit/55eaa7f47688e2a577fb83bdf0541e3575531bd3) Thanks [@drav0011](https://github.com/drav0011)! - The `ore-styled` template's scaffolded sources now import through the two meta packages the template actually installs — `core` from `@bedrock-core/server`, and `ui` / `createI18n` / navigation / ore-styled through the `@bedrock-core/ui` subpaths (`/config`, `/i18n`, `/navigation`, `/ore-styled`).

  0.10.1 slimmed the template's dependencies down to the meta packages but left the sources importing the individual packages (`@bedrock-core/server-runtime`, `@bedrock-core/config`, `@bedrock-core/i18n`, `@bedrock-core/navigation`, `@bedrock-core/ore-styled`), which a fresh scaffold no longer declares — so new projects could not resolve them.

## 0.10.1

### Patch Changes

- [`706f224`](https://github.com/bedrock-core/ui/commit/706f224db660635f77c23fe46aaadda90ad417f9) Thanks [@drav0011](https://github.com/drav0011)! - `--version` now reports the CLI's real version, and the scaffolded project installs the server stack through the `@bedrock-core/server` meta package.

  - `bedrock-core --version` was hardcoded to `0.1.1` and had been wrong since that release. It now reads the version out of the CLI's own `package.json` at runtime, so the flag cannot drift from the published package again.
  - The template's `@bedrock-core/config` + `@bedrock-core/i18n` + `@bedrock-core/server-runtime` dependencies collapse into the single `@bedrock-core/server` meta package — one install for the cross-addon server stack, matching how the docs describe it.
  - The template pins `packageManager: yarn@4.18.0` and pre-approves `@bedrock-core/*` in `.yarnrc.yml`, so `yarn install` in a fresh project runs without the interactive build-script approval prompt.

## 0.10.0

### Minor Changes

- [`b8b0eb3`](https://github.com/bedrock-core/ui/commit/b8b0eb3280e8f1031e0293bf5a4227f12a1f5640) Thanks [@drav0011](https://github.com/drav0011)! - The `ore-styled` template now scaffolds the FULL bedrock-core stack, not just a UI:

  - **Filter pipeline** `generator → guides → i18n → bundler`: JSON generation from `.ts` templates, MDX guides compiled to an in-game manifest, TS-first translations (`packs/data/i18n/<locale>.ts`) compiled to `.lang` files + typed runtime bundle, scripts bundled to one `main.js`.
  - **Server runtime**: `main.ts` calls `core.register()` with i18n-keyed display fields (`meta.*` via `i18n.key()`), the translation bundle, the guide manifest and a typed config schema (`config.ts`), then mounts the shared config UI with `ui(core)`.
  - **Generator samples** (folded in from the removed `starter-example`): a multi-file block template (`packs/BP/blocks/tutorial.block.ts`) and a single-file entity template (`packs/BP/entities/training_dummy.entity.ts`).
  - **Guides sample**: `packs/data/guides/en_US/` with a root page, a category and an admonition.
  - **i18n basics**: greeting with interpolation, a plural leaf, and `t()` / `key()` usage in the example screen and on player spawn.
  - New `{{CREATOR_ID}}` / `{{PACK_ID}}` template variables — author and project name sanitized into Minecraft-safe identifiers used for `core.register()`, the addon namespace and generated identifiers.

### Patch Changes

- [`576057f`](https://github.com/bedrock-core/ui/commit/576057f90b8253d7a5be46788abbd4d251eb11a1) Thanks [@drav0011](https://github.com/drav0011)! - The scaffolded BP manifest names itself with the same `meta.*` keys as the RP, instead of duplicating the project name and description in `packs/BP/texts/en_US.lang`.

  A pack's `header.name` / `header.description` are translation keys Bedrock resolves from **that pack's own** `texts/<locale>.lang`, which is why the BP could not simply borrow the RP's copy and every template shipped the strings twice. The i18n filter now emits the addon's `meta.*` branch — and only that branch — into `BP/texts/<locale>.lang` too, so both headers can point at the one declaration in `packs/data/i18n/`:

  ```jsonc
  // packs/BP/manifest.json
  "header": {
    "name": "{{CREATOR_ID}}_{{PACK_ID}}.meta.name",
    "description": "{{CREATOR_ID}}_{{PACK_ID}}.meta.description"
  }
  ```

  `packs/BP/texts/en_US.lang` is now the same comment the RP one already carried, pointing at `packs/data/i18n/`. Scaffolded projects therefore have the pack list read in each player's language, and renaming the addon is one edit rather than three.

  Requires the i18n filter version the template pins. Existing projects: delete `pack.name` / `pack.description` from `packs/BP/texts/<locale>.lang`, add a `meta` branch to `packs/data/i18n/<locale>.ts` if you have none, and point the BP header at `<namespace>.meta.name` / `.meta.description`.

- [`4efcf03`](https://github.com/bedrock-core/ui/commit/4efcf0377ae94e32e4bea05cbd9b046a27f9de1b) Thanks [@drav0011](https://github.com/drav0011)! - The scaffolding template ships its `.gitignore` under a name npm keeps.

  npm strips `.gitignore` from published tarballs, so a scaffolded project came out without one. The template now carries it as `gitignore` and the generator restores the dot after copying.

  Also in this release: the generator filter's schema output is ignored in the template's eslint config, the `@minecraft/server-ui` dependency is declared in the template BP manifest, and the template's regolith pins move to `guides-1.1.1` / `i18n-1.0.1`.
