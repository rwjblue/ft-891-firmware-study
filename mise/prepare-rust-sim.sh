#!/usr/bin/env bash
# Prepare the pinned rwjblue/ft891-sim checkout, Cargo dependency cache, and
# optional wasm32 target (used by `mise run setup` and GitHub Actions workflows).
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PIN_FILE="$ROOT/data/ft891-sim.toml"
NEED_WASM=0
NEED_NAPI=0
LOCAL_MODE=0
CORE_ONLY=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --wasm) NEED_WASM=1; shift ;;
    --napi) NEED_NAPI=1; shift ;;
    --local) LOCAL_MODE=1; shift ;;
    --core-only) CORE_ONLY=1; shift ;;
    *) echo "usage: mise/prepare-rust-sim.sh [--local] [--core-only] [--wasm] [--napi]" >&2; exit 2 ;;
  esac
done

REPO="$(sed -n 's/^repo[[:space:]]*=[[:space:]]*"\([^"]*\)".*/\1/p' "$PIN_FILE" | head -n 1)"
REV="$(sed -n 's/^rev[[:space:]]*=[[:space:]]*"\([^"]*\)".*/\1/p' "$PIN_FILE" | head -n 1)"
if [[ -z "$REPO" || ! "$REV" =~ ^[0-9a-f]{40}$ ]]; then
  echo "error: invalid ft891-sim pin in $PIN_FILE" >&2
  exit 1
fi

checkout_pinned() {
  local dest="$1"
  local parent tmp_dir actual
  if [[ -f "$dest/Cargo.toml" ]]; then
    actual="$(git -C "$dest" rev-parse HEAD 2>/dev/null || true)"
    if [[ "$actual" == "$REV" ]]; then
      return 0
    fi
  fi
  parent="$(dirname "$dest")"
  mkdir -p "$parent"
  tmp_dir="$(mktemp -d "$parent/.ft891-sim-${REV:0:12}-XXXXXX")"
  if ! (
    git init -q "$tmp_dir" &&
    git -C "$tmp_dir" remote add origin "$REPO" &&
    git -C "$tmp_dir" fetch -q --depth=1 origin "$REV" &&
    git -C "$tmp_dir" checkout -q --detach FETCH_HEAD
  ); then
    rm -rf "$tmp_dir"
    echo "error: failed to fetch pinned ft891-sim ($REPO@$REV)" >&2
    exit 1
  fi
  actual="$(git -C "$tmp_dir" rev-parse HEAD)"
  if [[ "$actual" != "$REV" ]]; then
    rm -rf "$tmp_dir"
    echo "error: ft891-sim checkout mismatch: got $actual, expected $REV" >&2
    exit 1
  fi
  rm -rf "$dest"
  if ! mv "$tmp_dir" "$dest" 2>/dev/null; then
    rm -rf "$tmp_dir"
    if [[ ! -f "$dest/Cargo.toml" ]]; then
      echo "error: failed to place ft891-sim checkout at $dest" >&2
      exit 1
    fi
  fi
}

if [[ "$CORE_ONLY" -eq 1 ]]; then
  DEST="${XDG_CACHE_HOME:-$HOME/.cache}/ft891-sim/$REV"
  TARGET_DIR="${RUNNER_TEMP:-${TMPDIR:-/tmp}}/ft891-sim-target"
  checkout_pinned "$DEST"
  if [[ -n "${GITHUB_ENV:-}" ]]; then
    printf 'CARGO_TARGET_DIR=%s\n' "$TARGET_DIR" >> "$GITHUB_ENV"
  fi
elif [[ "$LOCAL_MODE" -eq 1 ]]; then
  if [[ -n "${FT891_SIM_DIR:-}" && -f "$FT891_SIM_DIR/Cargo.toml" ]]; then
    DEST="$FT891_SIM_DIR"
  elif [[ -f "$ROOT/../ft891-sim/Cargo.toml" ]]; then
    DEST="$(cd "$ROOT/../ft891-sim" && pwd)"
  else
    DEST="${XDG_CACHE_HOME:-$HOME/.cache}/ft891-sim/$REV"
    checkout_pinned "$DEST"
  fi
else
  DEST="${RUNNER_TEMP:-${TMPDIR:-/tmp}}/ft891-sim"
  TARGET_DIR="${RUNNER_TEMP:-${TMPDIR:-/tmp}}/ft891-sim-target"
  checkout_pinned "$DEST"
  if [[ -n "${GITHUB_ENV:-}" ]]; then
    printf 'FT891_SIM_DIR=%s\n' "$DEST" >> "$GITHUB_ENV"
    printf 'CARGO_TARGET_DIR=%s\n' "$TARGET_DIR" >> "$GITHUB_ENV"
  fi
fi

echo "Prepared ft891-sim at $DEST"

CARGO_BIN="${CARGO:-cargo}"
if command -v "$CARGO_BIN" >/dev/null 2>&1; then
  (cd "$DEST" && "$CARGO_BIN" fetch --locked --quiet)
fi

if [[ "$NEED_WASM" -eq 1 ]] && command -v rustup >/dev/null 2>&1; then
  rustup target add wasm32-unknown-unknown
fi

if [[ "$NEED_NAPI" -eq 1 ]] && command -v "$CARGO_BIN" >/dev/null 2>&1; then
  (cd "$DEST" && "$CARGO_BIN" build --quiet --release -p ft891-sim-napi)
fi
