#!/usr/bin/env bash
# Run only by mise's optional h8 environment, after the source checksum matches.
set -euo pipefail
prefix="${MISE_TOOL_INSTALL_PATH:?}"
source_dir="$prefix/binutils-${MISE_TOOL_VERSION:?}"
build="$(mktemp -d)"
trap 'rm -rf "$build"' EXIT
cd "$build"
export MAKEINFO=true
"$source_dir/configure" --target=h8300-elf --disable-shared --disable-nls \
  --disable-werror --disable-gprofng --without-zstd --without-debuginfod
make -j"${H8_BUILD_JOBS:-4}" all-binutils
install -d "$prefix/bin"
install -m 755 binutils/objdump "$prefix/bin/h8300-elf-objdump"
