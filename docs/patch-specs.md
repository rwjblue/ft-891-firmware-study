# Building patches from TOML specs

`mise run build-patch` compiles original H8SX assembly and freestanding C from a declarative `patch.toml` spec and emits an [891flash JSON](https://github.com/fventuri/891flash/blob/80c6c2838abe86ac4e0b9ad85d46b2265f705943/docs/CREATING_A_PATCH.md) patch file. It never modifies a firmware image file or opens a serial port — applying, stacking, packing, and flashing belong to `891flash`.

For the end-to-end lifecycle from firmware mapping and simulation to flashing, see [Patch development workflow](patch-workflow.md). For working reference specs in this repo, see [`tests/h8/patch/patch.toml`](../tests/h8/patch/patch.toml) (C + assembly) and [`tests/h8/patch/ifshift.toml`](../tests/h8/patch/ifshift.toml) (assembly-only).

## Prerequisites

- Literal `bytes` edits need only the default `mise install`.
- Assembly (`*.s`) needs the [full H8 binutils](h8-toolchain.md#full-h8-binutils-and-c-compiler-setup) in your mise cache (`http:h8300-elf@2.47`).
- C (`*.c`) also needs `h8300-linux-gnu-gcc` on `PATH` or the `ft891-h8-cc:16.2.1` Docker image.

See [H8SX toolchain setup](h8-toolchain.md#full-h8-binutils-and-c-compiler-setup) before running `build-patch` with C or assembly sources.

## Spec format (`patch.toml`)

Place `patch.toml` beside your original sources. The [stock release profile](../data/stock-2022-12.toml) supplies the decoded filename, size, and SHA-256 for `target.main` and/or `target.panel`. This is a layout example, not a radio patch:

```toml
name = "FT-891 example"
version = "0.1"
note = "What the change does."
requires = ["key-bus"]
conflicts = ["modekeys"]

[allocations]
main_ram = [{ start = 0xff9020, end = 0xff9024, note = "example state" }]
fram = [{ start = 0x5800, end = 0x5810 }]

[target.main]
release = "01-10"

[[target.main.place]]
address = 0x80
sources = ["entry.s", "feature.c"]
headers = ["feature.h"]
over = "erased"
# size = 86  # Require an exact linked size, including alignment padding.

[[target.main.hook]]
address = 0x20
insn = "jsr"
symbol = "_feature"

[[target.main.ptr]]
address = 0x30
symbol = "_feature"
over = "erased"
expect = "ffffffff"

[[target.main.bytes]]
address = 0x180
hex = "d0c0"

[target.main.symbols]
_stock_routine = 0x120
```

### Schema and validation rules

- **Required top-level metadata:** `name`, `version`, and `note` are all required non-empty strings.
- **Stack metadata:** A valid lowercase spec directory name becomes the patch ID. Optional top-level `requires` and `conflicts` list unique patch IDs; do not list the patch itself or put an ID in both lists. The builder records these constraints; the stacker checks the full selection.
- **Allocation claims:** Under `[allocations]`, `main_ram`, `fram`, `main_slots` and `panel_slots` are arrays of nonempty half-open ranges (`start` inclusive, `end` exclusive, optional string `note`). Nonempty claims travel in the JSON; they neither allocate storage nor authorize a write.
- **External/stock FRAM access (`ft-891-patches`):** Keep `[[allocations.fram]]` for exclusive patch-owned persistent storage in the experimental FRAM arena (`0x5800..0x6000`). When a patch in [`rwjblue/ft-891-patches`](https://github.com/rwjblue/ft-891-patches) intentionally reads or writes shared stock FRAM or performs a read-only migration check of legacy/upstream FRAM, declare `[[allocations.fram_access]]` entries with half-open `start`/`end` inside the 32 KiB FRAM space (`0x0000..0x8000`), `access` (`"read"`, `"write"`, or `"rw"`), and a required non-empty `note`:

  ```toml
  [[allocations.fram_access]]
  start = 0x016e
  end = 0x0171
  access = "write"
  note = "Sync stock soft_key_assignments[0..2] on flush"

  [[allocations.fram_access]]
  start = 0x5600
  end = 0x560e
  access = "read"
  note = "Read-only migration check of upstream modekeys FRAM"
  ```

  In `ft-891-patches`, `tools/check_allocations.py` rejects `fram_access` spans that overlap a patch's own `allocations.fram` or any `write`/`rw` span that intersects `experimental_fram` or collides with an allocated FRAM range, `tools/acceptance_contracts.py` enforces the declared read/write permissions at runtime under `--assert-contracts`, and `tools/patchbuild.py` omits `fram_access` from emitted `.patch.json` when empty.
- **Pointers and expectations:** Each `[[target.<board>.ptr]]` writes a four-byte big-endian linked symbol address at an even offset. Unlike a place, its `over` defaults to `"stock"`. A hook, pointer or bytes edit may declare `expect` as hex matching its exact length. Only use synthetic or erased examples in public specs; keep stock bytes private.
- **Addresses and overlap:** `address` is a decoded flash file offset. Every `place` and `hook` must start on an even address; literal `bytes` may start at any offset. All writes must fit inside the 393,216-byte image and must not overlap.
- **Source and header lists:** `sources` lists `.s` and `.c` files relative to the spec directory (no symlinks, and filenames cannot start with `-` or `@`). `headers` is optional; list every local `.h` file needed by C sources (including transitive local includes), because only declared sources and headers enter the offline compiler container.
- **Symbols and hooks:** Stock symbols in `[target.<board>.symbols]` are explicit 24-bit addresses. A `jsr` or `jmp` hook occupies 4 bytes and must name a unique global or weak symbol defined at an even address in a `place` section. Placed objects cannot redefine a `[target.<board>.symbols]` name, and hook symbols cannot point directly to `[target.<board>.symbols]`.
- **`over` policy:** `over = "erased"` is the default for places and asserts that target bytes are `0xff` when `--image` is provided. Use `over = "stock"` for deliberate in-place replacements.

## Compiler, linker and ABI constraints

Keep these bare-metal rules in mind when writing C for `build-patch`:

- **Fixed GCC flags (`ft891study/h8cc.py`):** C sources are compiled with `-msx -std=c99 -Os -ffreestanding -fomit-frame-pointer -fno-jump-tables -Ic`. There is no `patch.toml` option for custom `-D`, `-I`, or optimization flags. Include local headers relative to the `.c` file (or from a `c/` subdirectory inside the `patch.toml` directory, listed in `headers`).
- **Bare linker — no `libgcc` or `libc`:** Linking runs `h8300-elf-ld -m h8300sxelf --no-relax` without standard libraries. Avoid C constructs that emit helper calls (such as `memcpy`, `memset`, or 32-bit divide/modulo), which will fail with undefined symbols.
- **No initialized RAM sections:** Nothing runs a C runtime startup loop to copy `.data` or zero `.bss`, so `.data`, `.bss`, and common symbols are rejected. Only `.text` and `.rodata` are linked into each `place`.
- **Leading-underscore symbol spelling:** Match the exact linker symbol name in `hook.symbol` and `[target.<board>.symbols]`. GCC builds can differ on leading underscores; see [`tests/h8/patch/fixture.c`](../tests/h8/patch/fixture.c) for using `__asm__("_sym")` to pin an explicit assembly label.
- **H8SX ABI mismatch with stock callers:** Stock MAIN and PANEL callers do **not** uniformly follow GCC's H8SX calling convention (see [Observed H8SX calling conventions](architecture.md#observed-h8sx-calling-conventions-and-abi)). Always wrap C routines hooked into stock code with a small assembly trampoline that saves and restores every live register and condition-code flag (`CCR`) expected by the stock call site. See [PANEL 01-01 startup display](studies/panel-splash.md#what-is-rebuilt) for a real example where preserving `ER1` and `CCR` was essential.

## Running `build-patch` (public vs. private JSON)

```sh
# Public mode (no stock firmware bytes — safe to share or commit)
mise run build-patch tests/h8/patch/patch.toml --out /tmp/example.patch.json \
  --gcc-image ft891-h8-cc:16.2.1
```

Omit `--gcc-image` when using `h8300-linux-gnu-gcc` on `PATH` (or for assembly-only / literal-byte specs). By default `--out` requires a new path. Use `--overwrite` only to atomically replace a regular output file, never a symlink or input. The parent directory must already exist. Neither flag relaxes private-path checks.

- **Default (public) JSON:** Contains only your original replacement bytes and stock image fingerprints. Safe to share or commit.
- **Private verification build (`--image`):** Pass one `--image` per target (`--image "$MAIN"` and `--image "$PANEL"` for a two-board spec, in either order) and choose a new output path in an existing directory **outside any Git or jj checkout**. Each image is matched by size and SHA-256 (not filename). The builder checks `over = "erased"` spans and populates `expect` (the overwritten stock bytes) and `result_sha256`. **Because `expect` contains stock Yaesu bytes, never commit or publish image-backed JSON.**

- **Private stackable build (`--stackable`):** Include `expect` but omit the standalone `result_sha256`, which would not describe a combined image. With `--image`, verify declared expectations against stock. Without it, every region needs an expectation (erased placements and pointers infer all-ff); the output must still be outside every checkout.

## Verifying the builder (`test-patch`)

`mise run check` tests spec validation and both JSON modes using synthetic inputs (no H8 tools required). With the optional H8 tools installed:

```sh
mise run test-patch --gcc-image ft891-h8-cc:16.2.1
mise run test-patch --upstream "$TOOLS"
```

- The first command links the C + assembly fixture in [`tests/h8/patch/`](../tests/h8/patch/), checks hook opcodes and destinations against the link map, and verifies placements against `objcopy`.
- The second command is assembly-only: it reproduces the 86-byte MAIN placement at `0x2f540` and both hooks at `0x3202` and `0x323c` of the [published IF-shift patch](https://github.com/fventuri/891flash/blob/80c6c2838abe86ac4e0b9ad85d46b2265f705943/patches/ft891_ifshift_preserve.patch.json) (inputs pinned in [`data/ifshift-source.sha256`](../data/ifshift-source.sha256)).

Neither test executes code on a CPU or reads Yaesu firmware. To execute a custom patch in H8SX simulation, see [Testing a custom patch in H8 simulation](h8-toolchain.md#testing-a-custom-patch-in-h8-simulation).
