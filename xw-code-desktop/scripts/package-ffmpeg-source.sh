#!/usr/bin/env bash
# Package the source of Electron's bundled FFmpeg next to the desktop binaries.
set -euo pipefail

output_dir=${1:?Specify an output directory}
mkdir -p "$output_dir"
output_dir=$(cd "$output_dir" && pwd)
desktop_dir=$(cd "$(dirname "$0")/.." && pwd)
electron=$(node -p 'require(process.argv[1]).devDependencies.electron' "$desktop_dir/package.json")
[[ "$electron" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
name="FFmpeg-source-electron-$electron"
work_dir=$(mktemp -d)
trap 'rm -rf -- "$work_dir"' EXIT
bundle="$work_dir/$name"
mkdir "$bundle"

download() {
  if [[ "${OS:-}" == Windows_NT ]]; then
    XW_SOURCE_URL="$1" XW_SOURCE_FILE="$(cygpath -w "$2")" pwsh -NoProfile -NonInteractive -Command \
      'Invoke-WebRequest -Uri $env:XW_SOURCE_URL -OutFile $env:XW_SOURCE_FILE -TimeoutSec 180 -MaximumRetryCount 2 -ErrorAction Stop'
  else
    curl --fail --location --silent --show-error --retry 3 --max-time 180 "$1" --output "$2"
  fi
}

electron_url="https://codeload.github.com/electron/electron/tar.gz/refs/tags/v$electron"
download "$electron_url" "$bundle/electron.tar.gz"
tar -xzf "$bundle/electron.tar.gz" -C "$work_dir" \
  "electron-$electron/DEPS" "electron-$electron/patches/ffmpeg" "electron-$electron/build/args"
electron_dir="$work_dir/electron-$electron"
chromium=$(node -p 'require("fs").readFileSync(process.argv[1], "utf8").match(/\x27chromium_version\x27:\s*\x27([\d.]+)\x27/)[1]' "$electron_dir/DEPS")
[[ "$chromium" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]
deps_url="https://raw.githubusercontent.com/chromium/chromium/$chromium/DEPS"
download "$deps_url" "$bundle/chromium-DEPS"
revision=$(node -p 'require("fs").readFileSync(process.argv[1], "utf8").match(/\x27ffmpeg_revision\x27:\s*\x27([a-f0-9]{40})\x27/)[1]' "$bundle/chromium-DEPS")
[[ "$revision" =~ ^[a-f0-9]{40}$ ]]

repo="https://chromium.googlesource.com/chromium/third_party/ffmpeg"
if ! download "$repo/+archive/$revision.tar.gz" "$bundle/ffmpeg-base.tar.gz"; then
  git init -q "$work_dir/ffmpeg-git"
  git -C "$work_dir/ffmpeg-git" fetch --depth 1 --no-tags "$repo.git" "$revision"
  [[ "$(git -C "$work_dir/ffmpeg-git" rev-parse FETCH_HEAD)" == "$revision" ]]
  git -C "$work_dir/ffmpeg-git" archive --format=tar.gz -o "$bundle/ffmpeg-base.tar.gz" FETCH_HEAD
fi

# Apply every patch in Electron's series before offering the original inputs.
# The original source archives retain upstream modes, notices and build files.
mkdir "$work_dir/ffmpeg"
tar -xzf "$bundle/ffmpeg-base.tar.gz" -C "$work_dir/ffmpeg"
test -s "$work_dir/ffmpeg/COPYING.LGPLv2.1"
git init -q "$work_dir/ffmpeg"
series="$electron_dir/patches/ffmpeg/.patches"
test -s "$series"
while IFS= read -r patch || [[ -n "$patch" ]]; do
  [[ -n "$patch" ]] || continue
  git -C "$work_dir/ffmpeg" -c core.autocrlf=false apply --whitespace=nowarn "$electron_dir/patches/ffmpeg/$patch"
done < "$series"

cat > "$bundle/README.txt" <<EOF
FFmpeg source for Electron $electron (Chromium $chromium)

XW Code Desktop uses the FFmpeg shared library from the upstream Electron
release. ffmpeg-base.tar.gz is the Chromium FFmpeg checkout at $revision.
electron.tar.gz includes the patches in application order, GN build arguments,
platform build instructions and Electron's license. chromium-DEPS records how
the Chromium release selected this library. The FFmpeg archive includes its
own license files, generated per-platform configuration and source lists.

To inspect the exact patched source on a Unix-like system, run these commands
from the extracted bundle directory:

  tar -xzf electron.tar.gz
  mkdir ffmpeg && tar -xzf ffmpeg-base.tar.gz -C ffmpeg
  git init -q ffmpeg
  patches_dir="\$PWD/electron-$electron/patches/ffmpeg"
  while IFS= read -r patch || [ -n "\$patch" ]; do
    [ -z "\$patch" ] || git -C ffmpeg apply "\$patches_dir/\$patch" || exit 1
  done < "\$patches_dir/.patches"

For a full build, follow electron-$electron/docs/development/build-instructions-gn.md
and the platform instructions in that directory using the v$electron tag.
build/args/release.gn and build/args/all.gn inside the Electron tree select
the official release settings, shared FFmpeg library, and codec configuration.

Electron source: $electron_url
Chromium dependency manifest: $deps_url
FFmpeg source: $repo/+/$revision/
EOF
tar -czf "$work_dir/$name.tar.gz" -C "$work_dir" "$name"
mv "$work_dir/$name.tar.gz" "$output_dir/$name.tar.gz"
echo "$output_dir/$name.tar.gz"
