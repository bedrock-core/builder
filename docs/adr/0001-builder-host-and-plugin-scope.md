# 0001. Builder host and plugin scope

Builder runs on Node.js. The plugin API lives in `@bedrock-core/builder`, and plugins register work through `setup(api)`. Node loads executable configuration and plugins, evaluates authored modules, resolves npm metadata, and runs plugin callbacks. Rust owns file inventory, JSON parsing, manifest inheritance, graph and output checks, and filesystem publication. Node-API lets Builder hand filesystem and graph work to Rust while keeping JavaScript callbacks in their native host.

Builder owns one Rolldown service. Build-time modules target Node.js. Runtime entries target Minecraft. Builder hooks handle pack files, artifact ownership, finalization, and validation. Rolldown hooks handle module resolution, transforms, and bundling.

Each profile declares its packs and its plugins. Plugin authors define eligibility through `when(pack)` using resolved manifest metadata. Builder evaluates that predicate against the packs in the selected profile. Required plugins inherit the selection unless configured explicitly. Compiler hooks and requirements can opt into directly linked packs in that profile.
