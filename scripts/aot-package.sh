#!/usr/bin/env bash
# Run from the repository root with a fresh output directory.
set -euo pipefail
[[ $# == 1 ]] || { echo "Usage: bash scripts/aot-package.sh OUTPUT_DIRECTORY" >&2; exit 1; }
out=${1:?pass an empty directory for the archive and checksum}
mkdir -p "$out"
out=$(cd "$out" && pwd -P)
case "$(uname -sm)" in
  'Darwin arm64') target=aarch64-apple-darwin ;;
  'Linux x86_64') target=x86_64-unknown-linux-gnu ;;
  *) echo "Unsupported platform. Build on macOS arm64 or Linux x64." >&2; exit 1 ;;
esac
version=$(bun -p 'require("./package.json").version')
stem="ares-v$version-$target"
stage=$(mktemp -d)
stage=$(cd "$stage" && pwd -P)
trap 'rm -r "$stage"' EXIT
bun run scripts/aot-build.ts "$stage/ares"
cd "$out"
# Avoid AppleDouble entries in archives created by macOS bsdtar.
COPYFILE_DISABLE=1 tar -czf "$stem.tar.gz" -C "$stage" ares
tar -tzf "$stem.tar.gz" > "$stage/list"
printf 'ares\n' | cmp - "$stage/list"
mkdir "$stage/extracted"
tar -xzf "$stem.tar.gz" -C "$stage/extracted"
actual=$(cd "$stage/extracted" && ./ares --version)
[[ "$actual" == "$version" ]] || { echo "Expected $version, got $actual. Rebuild from the release commit." >&2; exit 1; }
shasum -a 256 "$stem.tar.gz" > "$stem.sha256"
shasum -a 256 -c "$stem.sha256"
printf '%s\n' "$out/$stem.tar.gz" "$out/$stem.sha256"
