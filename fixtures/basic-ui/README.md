# Basic UI and i18n fixture

1. Build with `npm run bc-builder -- build --config fixtures/basic-ui/config.mts`.
2. Author the [screen](packs/resources/ui/menu.screen.tsx) in the resource pack?s `ui/` directory. The [behavior-pack entry](packs/gameplay/scripts/main.ts) opens it when a player interacts with an entity tagged `ui_fixture_menu`.
3. Export `createI18n({ en_US, es_ES })` from [the resource pack?s texts module](packs/resources/texts/index.ts). The screen uses `i18n.raw()` for a client-resolved label. The behavior script uses `i18n.forPlayer()` for chat text.

The [config](config.mts) enables UI and its built-in i18n dependency. The UI plugin links the screens into one resource-pack definition set and attaches runtime registration to the screen module used by the behavior script. The i18n plugin publishes the client language files and supplies the owning namespace during compilation. Builder writes both packs to `dist/` inside the fixture.

UI integrations can enable `ui({ testMetadata: true })`. The resource-pack metadata sidecar contains final UI file hashes. Builder writes generated navigation declarations to `.bedrock-core/generated/ui/` in the fixture root.
