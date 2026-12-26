#!/usr/bin/env bash
# Build freestanding site/web/ft891sim.wasm from the pinned Rust ft891-sim workspace
# (FT891_SIM_DIR, sibling ../ft891-sim, or cached checkout from data/ft891-sim.toml).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="${1:-$ROOT/site/web/ft891sim.wasm}"
BACKEND="$(printf '%s' "${FT891_SIM_BACKEND:-rust}" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')"

if [[ "$BACKEND" != "rust" ]]; then
  echo "error: unsupported FT891_SIM_BACKEND='$BACKEND' (only 'rust' is supported; the simulator lives in rwjblue/ft891-sim)" >&2
  exit 1
fi

# Prefer the prebuilt freestanding WASM bundled in @rwjblue/ft891-sim unless
# FT891_SIM_DIR explicitly overrides to a local Rust simulator checkout.
if [[ -z "${FT891_SIM_DIR:-}" ]]; then
  PREBUILT_WASM="$(cd "$ROOT" && node --input-type=module -e '
    import { existsSync } from "node:fs";
    try {
      const { WASM_PATH } = await import("@rwjblue/ft891-sim/wasm");
      if (WASM_PATH && existsSync(WASM_PATH)) process.stdout.write(WASM_PATH);
    } catch {}
  ' 2>/dev/null || true)"
  if [[ -n "$PREBUILT_WASM" && -f "$PREBUILT_WASM" ]]; then
    mkdir -p "$(dirname "$OUT")"
    TMP_OUT="${OUT}.tmp.$$"
    cp "$PREBUILT_WASM" "$TMP_OUT"
    mv "$TMP_OUT" "$OUT"
    ls -lh "$OUT"
    exit 0
  fi
fi

resolve_rust_sim_dir() {
  if [[ -n "${FT891_SIM_DIR:-}" ]]; then
    if [[ ! -f "$FT891_SIM_DIR/Cargo.toml" ]]; then
      echo "error: FT891_SIM_DIR requires an ft891-sim checkout at '$FT891_SIM_DIR'" >&2
      exit 1
    fi
    printf '%s\n' "$FT891_SIM_DIR"
    return
  fi
  if [[ -f "$ROOT/../ft891-sim/Cargo.toml" ]]; then
    (cd "$ROOT/../ft891-sim" && pwd)
    return
  fi
  local pin_file="$ROOT/data/ft891-sim.toml"
  local rev dest
  rev="$(sed -n 's/^rev[[:space:]]*=[[:space:]]*"\([^"]*\)".*/\1/p' "$pin_file" | head -n 1)"
  if [[ ! "$rev" =~ ^[0-9a-f]{40}$ ]]; then
    echo "error: invalid ft891-sim pin in '$pin_file'" >&2
    exit 1
  fi
  dest="${XDG_CACHE_HOME:-$HOME/.cache}/ft891-sim/$rev"
  if [[ -f "$dest/Cargo.toml" ]]; then
    printf '%s\n' "$dest"
    return
  fi
  echo "error: pinned ft891-sim checkout (${rev:0:12}) not found at '$dest'; run 'mise run setup' (or set FT891_SIM_DIR)" >&2
  exit 1
}

SIM_DIR="$(resolve_rust_sim_dir)"
CARGO_BIN="${CARGO:-cargo}"
if ! command -v "$CARGO_BIN" >/dev/null 2>&1; then
  echo "error: building ft891sim.wasm requires 'cargo' on PATH (or CARGO)" >&2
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

mkdir -p "$(dirname "$OUT")"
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
ls -lh "$OUT"
