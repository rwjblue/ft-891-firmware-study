#!/usr/bin/env bash
set -euo pipefail

case "$(uname -s):$(uname -m)" in
  Darwin:arm64) platform=mac_arm_64 ;;
  Darwin:x86_64) platform=mac_x86_64 ;;
  Linux:aarch64|Linux:arm64) platform=linux_arm_64 ;;
  Linux:x86_64) platform=linux_x86_64 ;;
  *) echo 'Unsupported host for the pinned Ghidra decompiler.' >&2; exit 1 ;;
esac

decompiler="$1/Ghidra/Features/Decompiler"
bin="$decompiler/os/$platform"
# The release bundles decompile for Linux x86-64, but not macOS or Linux ARM64.
[[ -x "$bin/decompile" ]] && exit 0
if ! command -v make >/dev/null || ! command -v c++ >/dev/null; then
  echo 'Install a host C++ compiler and make to build the Ghidra decompiler.' >&2
  exit 1
fi

scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
cp -Rp "$decompiler/src/decompile/cpp" "$scratch/"
echo "Building the Ghidra decompiler for $platform from the pinned release sources."
# Use the host compiler's architecture, not the Makefile's x86 defaults.
make -s -C "$scratch/cpp" -j4 ghidra_opt ARCH_TYPE= ADDITIONAL_FLAGS= CXX='c++ -std=c++11'
mkdir -p "$bin"
install -m 755 "$scratch/cpp/ghidra_opt" "$bin/decompile"
