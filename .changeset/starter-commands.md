---
"@bedrock-core/cli": patch
---

Declare each starter profile directly in `config.mts`. The full starter registers a schema from `scripts/settings.ts` with `registerConfig()`, enables the Config plugin and imports screens and translations from the resource pack.
