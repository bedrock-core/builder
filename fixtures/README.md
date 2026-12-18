# Builder fixtures

Build a fixture from the repository root with `yarn bc-builder build --config fixtures/<name>/config.mts`.

## Acceptance

From a clean Builder checkout, run the same source checks as CI.

```sh
yarn install --immutable
yarn prepare:types
yarn check
yarn acceptance
```

`yarn acceptance` builds the behavior pack and both linked resource packs in a
temporary project. It checks the generated item, loot table and script bundle,
then validates the assembled packs with Creator Tools and Bedrock Types.

`yarn acceptance:native` also builds the GameTest profile and runs both tests
on the server configured in `bds-runner.json`. Reports go to
`.bedrock-core/acceptance/`. The Minecraft update workflow supplies the
candidate dependencies, exact server version and report paths.

Use `yarn test:builder` in the UI compiler and Guides workspaces for their
integration suites. The Test CLI workflow exercises fresh starter projects
against the registry.
