# 0001. Builder host and plugin scope

Builder runs on Node.js. Plugins declare named hooks directly or return them from `configResolved` for one build. Node loads executable configuration and plugins, evaluates authored modules, resolves npm metadata, and runs plugin callbacks. Rust owns file inventory, JSON parsing, manifest inheritance, graph and output checks, and filesystem publication.

Builder owns one Rolldown service. Build-time modules target Node.js. Runtime entries target Minecraft. Builder hooks handle pack files, artifact ownership, finalization, and validation. Rolldown hooks handle module resolution, transforms, and bundling.

Each profile explicitly lists its plugins. Plugin and hook filters select pack kinds and file IDs. An optional `when(pack)` predicate can narrow the selection using resolved manifest metadata. On each eligible pack, every plugin named in `requires.before` must appear earlier in the profile and every plugin named in `requires.after` must appear later. Compiler hooks can opt into directly linked packs.
