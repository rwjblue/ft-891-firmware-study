#!/usr/bin/env bash
# Stage freestanding site/web/ft891sim.wasm and its lockstep browser C674x WASM JIT
# & runtime companion (site/web/c674x_wasm_jit.js) from @rwjblue/ft891-sim (or a
# local FT891_SIM_DIR / sibling / cached rwjblue/ft891-sim Rust workspace).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="${1:-$ROOT/site/web/ft891sim.wasm}"
JIT_OUT="$(dirname "$OUT")/c674x_wasm_jit.js"
BACKEND="$(printf '%s' "${FT891_SIM_BACKEND:-rust}" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')"

if [[ "$BACKEND" != "rust" ]]; then
  echo "error: unsupported FT891_SIM_BACKEND='$BACKEND' (only 'rust' is supported; the simulator lives in rwjblue/ft891-sim)" >&2
  exit 1
fi

stage_file() {
  local src="$1"
  local dst="$2"
  mkdir -p "$(dirname "$dst")"
  local tmp="${dst}.tmp.$$"
  cp "$src" "$tmp"
  mv "$tmp" "$dst"
  ls -lh "$dst"
}

# Prefer the prebuilt freestanding WASM + lockstep JIT runtime bundled in
# @rwjblue/ft891-sim unless FT891_SIM_DIR explicitly overrides to a local checkout.
if [[ -z "${FT891_SIM_DIR:-}" ]]; then
  PREBUILT_PATHS="$(cd "$ROOT" && node --input-type=module -e '
    import { existsSync } from "node:fs";
    try {
      const { WASM_PATH, JIT_PATH } = await import("@rwjblue/ft891-sim/wasm");
      if (WASM_PATH && JIT_PATH && existsSync(WASM_PATH) && existsSync(JIT_PATH)) {
        process.stdout.write(`${WASM_PATH}\n${JIT_PATH}\n`);
      }
    } catch {}
  ' 2>/dev/null || true)"
  if [[ -n "$PREBUILT_PATHS" ]]; then
    PREBUILT_WASM="$(printf '%s\n' "$PREBUILT_PATHS" | sed -n '1p')"
    PREBUILT_JIT="$(printf '%s\n' "$PREBUILT_PATHS" | sed -n '2p')"
    if [[ -f "$PREBUILT_WASM" && -f "$PREBUILT_JIT" ]]; then
      stage_file "$PREBUILT_WASM" "$OUT"
      stage_file "$PREBUILT_JIT" "$JIT_OUT"
      exit 0
    fi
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
JIT_SRC="$SIM_DIR/packages/ft891-sim/c674x_wasm_jit.js"
if [[ ! -f "$JIT_SRC" ]]; then
  echo "error: missing browser JIT runtime at '$JIT_SRC'" >&2
  exit 1
fi
stage_file "$BUILT" "$OUT"
stage_file "$JIT_SRC" "$JIT_OUT"
