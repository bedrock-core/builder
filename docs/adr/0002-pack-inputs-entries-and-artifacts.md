# 0002. Pack inputs, entries, and artifacts

Builder resolves a version 3 manifest for each pack. A base or profile manifest can be JSON or a TS/JS module with a default export. Project-relative `extends` merges objects recursively and replaces arrays and scalars. Profiles preserve authored UUIDs unless they explicitly supply different identities. Builder resolves pack links from manifest dependencies. [Bedrock manifest reference](https://learn.microsoft.com/en-us/minecraft/creator/reference/content/addonsreference/packmanifest)

| Input or artifact | Contract |
| --- | --- |
| Runtime entry | A selected script module names the source. Builder emits one JavaScript bundle per entry and records the output path in `manifest.json`. Declared Minecraft modules remain runtime imports. |
| Build-time module | A plugin selects a module to evaluate for a build result. Templates can export a serializable value, a promise, a factory, or a tuple for multiple files. |
| Pack file | Authored files are copied unless they are source-only or consumed by a rule. Generated files name a destination pack and pack-relative path. |
| Intermediate or virtual module | Consumers read intermediate data by artifact ID or import it during compilation. Virtual modules register a pack-scoped import. |

Every output path has one final owner. A producer can explicitly replace an eligible staged file, such as a template replacing JSON beside it. Pack links route content between packs. Artifact dependencies order the jobs that produce and consume it.
