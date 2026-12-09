#!/usr/bin/env bash
# Build only GNU sim and its host libraries; no compiler or radio software.
set -euo pipefail
prefix="${MISE_TOOL_INSTALL_PATH:?}"
version="${MISE_TOOL_VERSION:?}"
src="$prefix/gdb-${version%%-*}"
patch -d "$src" -p1 < "$MISE_CONFIG_ROOT/mise/sim-single-register.patch"
build="$(mktemp -d)"
trap 'rm -rf "$build"' EXIT
cd "$build"
export MAKEINFO=true
"$src/configure" --target=h8300-elf --disable-gdb --disable-gdbserver \
  --disable-nls --disable-werror --disable-gprofng --without-debuginfod --without-zstd
make -j"${H8_BUILD_JOBS:-4}" all-sim
install -d "$prefix/bin"
install -m 755 sim/h8300/run "$prefix/bin/h8300-elf-run"
