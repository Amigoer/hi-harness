#!/usr/bin/env bash
set -euo pipefail

# Run from the assembled workspace. CI can place artifacts outside the source tree.
output=${1:-"$PWD/.runtime/macos-dist/unsigned"}
pnpm install --frozen-lockfile
pnpm check:full
pnpm package:mac:unsigned "$output"
(cd "$output" && shasum -a 256 -c ./*.dmg.sha256)
for image in "$output"/*.dmg; do
  hdiutil verify "$image"
done
