#!/usr/bin/env bash
# Build freestanding site/web/ft891sim.wasm from sim/core/*.c + sim/wasm/wasm_api.c
# (default FT891_SIM_BACKEND=c), or from the Rust ft891-sim workspace when
# FT891_SIM_BACKEND=rust (FT891_SIM_DIR defaults to ../ft891-sim).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="${1:-$ROOT/site/web/ft891sim.wasm}"
BACKEND="$(printf '%s' "${FT891_SIM_BACKEND:-c}" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')"

write_backend_stamp() {
  local out_dir out_abs out_hash stamp_file
  out_dir="$(dirname "$OUT")"
  mkdir -p "$out_dir"
  out_abs="$(cd "$out_dir" && pwd)/$(basename "$OUT")"
  if command -v sha256sum >/dev/null 2>&1; then
    out_hash="$(printf '%s' "$out_abs" | sha256sum | cut -c1-16)"
  else
    out_hash="$(printf '%s' "$out_abs" | shasum -a 256 | cut -c1-16)"
  fi
  stamp_file="${TMPDIR:-/tmp}/ft891-wasm-backend-${out_hash}.stamp"
  printf '%s\n' "$1" > "$stamp_file"
}

if [[ "$BACKEND" == "rust" ]]; then
  SIM_DIR="${FT891_SIM_DIR:-$ROOT/../ft891-sim}"
  if [[ ! -f "$SIM_DIR/Cargo.toml" ]]; then
    echo "error: FT891_SIM_BACKEND=rust requires an ft891-sim checkout at '$SIM_DIR' (set FT891_SIM_DIR)" >&2
    exit 1
  fi
  CARGO_BIN="${CARGO:-cargo}"
  if ! command -v "$CARGO_BIN" >/dev/null 2>&1; then
    echo "error: FT891_SIM_BACKEND=rust requires 'cargo' on PATH (or CARGO)" >&2
    exit 1
  fi
  if [[ -n "${CARGO_TARGET_DIR:-}" ]]; then
    case "$CARGO_TARGET_DIR" in
      /*) TARGET_DIR="$CARGO_TARGET_DIR" ;;
      *) TARGET_DIR="$PWD/$CARGO_TARGET_DIR" ;;
    esac
  else
    TARGET_DIR="$(cd "$SIM_DIR" && pwd)/target"
  fi
  (
    cd "$SIM_DIR"
    RUSTFLAGS="${RUSTFLAGS:+$RUSTFLAGS }-C link-arg=--export-table" \
      "$CARGO_BIN" build \
        --target-dir "$TARGET_DIR" \
        --target wasm32-unknown-unknown \
        --profile release-wasm \
        -p ft891-sim-wasm
  )
  BUILT="$TARGET_DIR/wasm32-unknown-unknown/release-wasm/ft891_sim_wasm.wasm"
  TMP_OUT="${OUT}.tmp.$$"
  cp "$BUILT" "$TMP_OUT"
  mv "$TMP_OUT" "$OUT"
  write_backend_stamp "rust"
  ls -lh "$OUT"
  exit 0
elif [[ "$BACKEND" != "c" ]]; then
  echo "error: unsupported FT891_SIM_BACKEND='$BACKEND' (expected 'c' or 'rust')" >&2
  exit 1
fi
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

write_backend_stamp "c"
ls -lh "$OUT"
