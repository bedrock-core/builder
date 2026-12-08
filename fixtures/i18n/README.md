# Ranger Lodge localization fixture

Build this resource pack with `bc-builder build --config fixtures/i18n/config.mts`. The two locale modules define the supply counter's text, nested references, interpolated arguments, and plural forms. The authored `en_US.lang` supplies the ranger's entity name and `languages.json` sets the locale order.

The i18n plugin publishes Bedrock language files and the catalog under `dist/resources/texts`. Generated TypeScript declarations are in `dist/.bedrock-core/generated/i18n/resources`. Translation source modules stay in the authoring tree.
