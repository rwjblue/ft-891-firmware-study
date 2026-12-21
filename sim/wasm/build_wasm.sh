#!/usr/bin/env bash
# Build freestanding site/web/ft891sim.wasm from sim/core/*.c + sim/wasm/wasm_api.c.
# Uses `zig cc -target wasm32-freestanding` if available, or `clang --target=wasm32` + `wasm-ld`.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="${1:-$ROOT/site/web/ft891sim.wasm}"
SRCS=(
  "$ROOT/sim/core/h8sx.c"
  "$ROOT/sim/core/fram.c"
  "$ROOT/sim/core/dsp_mock.c"
  "$ROOT/sim/core/c674x.c"
  "$ROOT/sim/core/ft891_dsp_board.c"
  "$ROOT/sim/core/ft891_board.c"
  "$ROOT/sim/wasm/wasm_api.c"
  "$ROOT/sim/wasm/wasm_dsp_jit_bridge.c"
)

if command -v zig >/dev/null 2>&1; then
  zig cc -target wasm32-freestanding -std=c99 -O2 \
    -Wall -Wextra -Werror -pedantic \
    -nostdlib -Wl,--no-entry -Wl,--export-dynamic -Wl,--export-table -Wl,--strip-all \
    -I"$ROOT/sim/core" \
    "${SRCS[@]}" \
    -o "$OUT"
elif command -v clang >/dev/null 2>&1 && command -v wasm-ld >/dev/null 2>&1; then
  TMP="$(mktemp -d)"
  trap 'rm -rf "$TMP"' EXIT
  OBJS=()
  for s in "${SRCS[@]}"; do
    obj="$TMP/$(basename "$s" .c).o"
    clang --target=wasm32 -nostdlib -std=c99 -O2 \
      -Wall -Wextra -Werror -pedantic \
      -I"$ROOT/sim/core" -c "$s" -o "$obj"
    OBJS+=("$obj")
  done
  wasm-ld --no-entry --export-dynamic --export-table --strip-all "${OBJS[@]}" -o "$OUT"
else
  echo "error: need either 'zig' or 'clang'+'wasm-ld' to build ft891sim.wasm" >&2
  exit 1
fi

ls -lh "$OUT"
