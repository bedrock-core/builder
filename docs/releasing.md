# Releasing

Builder packages and the scaffold CLI publish separately. Stable versions use
the npm `latest` tag. Prereleases use `next`. Both local npm authentication and
GitHub Actions trusted publishing use the npm CLI to publish verified tarballs.

Each Builder stage and plugin has an independent Changesets version. A release
updates packages selected by changesets and dependents that need updated dependency
versions. Unaffected plugins keep their current versions.
Publication and tagging skip versions with existing package release tags. Fetch
all release tags before running these commands.

For unpublished cross-repository builds, use the
[local package workflow](local-packages.md). It publishes source snapshots to the
project-owned loopback registry and checks isolated installed consumers.

## Version and verify

Apply queued Changesets, update the lockfile, and commit the resulting versions
and changelogs before publishing.

```sh
yarn version:packages
yarn install
yarn release
yarn publish-release --scope builder --dry-run
```

`yarn release` runs the source and fixture checks, then runs `yarn pack-release`
and `yarn test:packages`. The latter installs the tarballs together in a fresh
npm project, imports the JavaScript entry points, checks declarations and builds
linked packs with the installed `bc-builder` command.

## Verify both native targets

Use the **Release** workflow on `main` for publication. It builds the Windows
x64 binary, packages it alongside the Linux x64 binary and tests the same
tarballs on both systems. The publisher checks the SHA-512 digests in both
platform reports and compares each candidate with a fresh pack.

For local verification, `yarn pack-release` includes the current platform.
To test a combined package, run `yarn build:native --release` on the second
platform at the same commit. Set `BUILDER_EXTRA_NATIVE` to the resulting
`.bedrock-core/release/native/win32-x64.node` or `linux-x64.node` file before
packing. Copy the tarballs and `index.json` to the other checkout and run
`yarn test:packages` there. Keep both `verified-<platform>-x64.json` files
beside `verified.json` in `.bedrock-core/release/tarballs/`. Repacking clears
the verification records.

## Publish Builder packages

After both platform checks, authenticate with npm and publish in dependency order.

```sh
npm login --registry https://registry.npmjs.org
yarn publish-release --scope builder
yarn tag-release --scope builder
```

Push the release commit and annotated tags to the repository. The CLI is excluded
from this package group. An existing registry version is accepted only when its
archive integrity matches the checked tarball.

## Publish the CLI

Publish its runtime dependencies and matching shared UI resource pack first.
After applying the owning repositories' versions, synchronize the starter:

```sh
yarn sync:cli
yarn release
```

The Linux CLI workflow tests the packed CLI with npm, Yarn and pnpm. It creates
full, script-only and resource-only projects against registry dependencies.
Its report and the exact tested tarball are required for CLI publication:

```sh
yarn publish-release --scope cli
yarn tag-release --scope cli
```

Set `BEDROCK_CLI_TARBALL` and `BEDROCK_CLI_SMOKE_SUMMARY` to the tested artifact
and passing report. File-backed Builder smoke tests do not satisfy this gate.

## GitHub Actions

Pushes to main maintain the Changesets version PR. A manual Release run selects
either Builder or CLI publication after that PR has merged. Configure npm trusted
publishing for the repository and `.github/workflows/publish.yml` before using
the workflow's publish job. Version PR creation does not publish packages.

## Publish Minecraft-versioned packages

**Update Minecraft packages** runs when Renovate updates the Minecraft sources
branch. It matches upstream inputs to the BDS and SDK matrix, generates candidate
packages, and opens or refreshes one PR with the release pins. The workflow
attaches distributions, diffs, and validation results. Candidates with findings
that need review are draft PRs. Unavailable upstream releases are reported as
pending.

Run the workflow manually in `audit` mode to check reviewed versions, or select
`update` on `main` to evaluate new inputs. The optional schema and samples tag
inputs select specific upstream releases.

After merging a release PR, run **Publish Minecraft packages** from `main`.
Choose `types`, `asset-maps`, or `both`, and enter the reviewed version for
each selected package. Each job audits and verifies its own npm tarball. For
npm trusted publishing, configure `publish-minecraft-packages.yml` for each
package.

## Package contents and manifest checks

Use Node.js 26.15.1 or newer. Install Corepack with `npm install --global corepack`
and enable it with `corepack enable` to run the repository's pinned Yarn.
Published packages expose JavaScript and declarations through explicit exports.
Archives and integrity receipts live under
`.bedrock-core/release/tarballs/`.

Run `yarn check` for the Builder checks. To verify just the manifest pipeline
with the local native module, use the following commands.

```sh
yarn build:native
node --test test/manifest.test.ts
```

The manifest fixture resolves the installed addon package to a required pack
UUID and version. The tests also check that the addon namespace reaches the
script bundle and that the native manifest contains only load requirements.

The Server plugin tests cover API clients imported with and without a pack
requirement. Run those checks in the Server repository.
