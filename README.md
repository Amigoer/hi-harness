# hi harness

hi harness helps a personal agent follow goals over time. Keep tasks and progress with each goal, connect a message source, and ask the assistant to check back on a schedule.

[Website](https://hi-harness.com/) | [English docs](https://hi-harness.com/docs/) | [中文文档](https://hi-harness.com/docs/zh/) | [Illustrated first goal](docs/guides/first-goal.md) | [Developer guides and documentation source](docs/README.md)

## Develop locally

The public build selects its distribution through the root `distribution.json`. The desktop and runtime share the plugin selection in `distributions/public/plugin-packages.json`. Use Node.js 22.19 or later and pnpm 10.32.1.

```sh
pnpm install --frozen-lockfile
pnpm check:full
```

The full check verifies workspace boundaries, formatting and types, builds the workspace, and runs unit, integration, end-to-end and platform tests. Native coverage depends on the host platform. Use `pnpm dev` for desktop development on macOS. See [Run from source](docs/developers/source-dev.md).

## Build the macOS package

On an Apple silicon Mac, install the official standalone Node.js 22.x distribution (22.22.3 or later), Xcode Command Line Tools, and Swift 6.2 or later on your path. Build a DMG and checksum for local verification:

```sh
pnpm package:mac:unsigned
```

The output is in `.runtime/macos-dist/unsigned/`. Configure a Developer ID signing identity for `pnpm package:mac:signed` and notarize the result for distribution. Release versions, build numbers and update settings are in `distributions/public/config/desktop-release.json`. The public build defaults to manual updates. To enable an official HTTPS update service, remove `manualUpdates`, set `manifestURL`, and add the HTTPS origin to `updateOrigins` in the distribution selection.

Release maintainers can set `HH_RELEASE_AUDIT_POLICY` to a separate JSON audit policy with `blockedDomains` and `blockedPackagePrefixes` to check deployed contents. The public build ships with desktop model presets disabled. Users can choose their own service during setup. Initial source selection is in `distributions/public/config/desktop-ingestion.json`.

## Contribute

The public repository owns the common host, SDKs, plugin interfaces and public defaults. Branch from the current maintenance branch and describe the change and its verification in the merge request. Downstream distributions upgrade using pinned commits and maintain their own plugins, adapters and configuration.

Before submitting, run `pnpm check` and the tests covering your change. On Apple silicon macOS, `bash scripts/build/verify-macos.sh` reproduces the frozen install, full checks, DMG build, checksum comparison and disk-image verification.
