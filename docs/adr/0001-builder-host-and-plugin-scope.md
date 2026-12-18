# 0001. Builder host and plugin scope

Builder runs on Node.js. Plugins declare named hooks directly or return them from `configResolved` for one build. Node loads executable configuration and plugins, evaluates authored modules, resolves npm metadata, and runs plugin callbacks. Rust handles file inventory, JSON parsing, manifest inheritance, file filtering, hook ordering, job planning, artifact ownership, input fingerprints and filesystem publication. Node invokes the selected callbacks and settles their promises.

A `buildPack` handler can use `this.findCalls({ from, imported, pack })` to discover declarations. A native worker builds one Oxc index per queried pack per build. It follows static imports and re-exports from the manifest entries, using authored sources after `transformFile`. Call matching uses the imported binding. Argument evaluation reads static JSON data without executing the module. The index records resolution inputs even when a query returns no calls.

Builder owns one Rolldown service. Build-time modules target Node.js. Runtime entries target Minecraft. Builder hooks handle pack files, artifact ownership, finalization, and validation. Rolldown hooks handle module resolution, transforms, and bundling.

Each profile explicitly lists its plugins. Plugin and hook filters select pack kinds and file IDs. An optional `when(pack)` predicate can narrow the selection using resolved manifest metadata. On each eligible pack, every plugin named in `requires.before` must appear earlier in the profile and every plugin named in `requires.after` must appear later. Compiler hooks can opt into directly linked packs.
