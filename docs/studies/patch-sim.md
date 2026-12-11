# Patched-image H8SX stack simulation (`patch_sim`)

This harness bridges static stock-firmware verification (`c/*.c` differential models) and real firmware patch stacks (`patch.toml` + `891flash` `.patch.json`). Rather than executing patches in isolation against mock stubs, [`ft891study/patchsim.py`](../../ft891study/patchsim.py) composes one or more patches onto a full 384 KiB decoded stock **MAIN `01-10`** and/or **PANEL `01-01`** binary (or a self-contained synthetic H8SX binary) and executes the **patched stock bytes and linked caves at their true flash addresses** in `h8300-elf-run --h8300sx`.

## What it checks

1. **Stack metadata & allocation safety:** enforces `requires`, `conflicts`, and non-overlapping `main_ram`, `panel_ram`, and `fram` ranges declared under `[allocations]`.
2. **Flash & symbol safety (`patch.toml` + `.patch.json`):** links every `[[target.<board>.place]]` at its exact cave address via `h8300-elf-ld --no-relax` (rejecting writable `.data`/`.bss`/common sections), validates exact `size`, resolves every `[[target.<board>.hook]]` (`jmp`/`jsr`) and `[[target.<board>.ptr]]` (32-bit big-endian pointer) to an even placed symbol, checks `over = "erased"` (`0xFF`) and `.patch.json` `expect` bytes against the base image, and rejects any byte-level flash overlap across the combined stack.
3. **End-to-end patched H8SX execution & cross-board piping:** overlays boundary stubs only at unpatched external callees (refusing to overwrite any byte touched by a patch), backs `fram_read_block`/`fram_write_block` with a persistent 32 KiB virtual FRAM buffer, executes generic MAIN/PANEL hook & callback ordering scenarios (`ER7` stack balance, unhooked key pass-through, `panel_stage_operating_frame`, and Page 0/Page 4 coexistence without printing stock artwork). Per-patch behavioral acceptance assertions live in declarative `.sim.toml` scripts (`mise run sim-script`) and `ft-891-patches`'s dual-MCU suites.

## Verification

- **Engine & CLI:** [`ft891study/patchsim.py`](../../ft891study/patchsim.py), [`mise/tasks/test-patch-sim`](../../mise/tasks/test-patch-sim), [`tests/h8/patch_sim/README.md`](../../tests/h8/patch_sim/README.md).
- **Synthetic H8SX proof:** `mise run test-patch-sim -- --synthetic` verifies a 4-patch stack (3 `patch.toml` patches + 1 `.patch.json` overlay) end-to-end with zero firmware required (using the built-in MIT `h8sx_elf_run` runner).
- **Offline CI coverage:** [`tests/test_patch_sim.py`](../../tests/test_patch_sim.py) (`mise run check`) verifies `patch.toml` and `.patch.json` parsing, `expect`-byte mismatch rejection, `requires`/`conflicts`, RAM/FRAM allocation overlap rejection, mixed flash overlap & non-erased byte rejection, and stub protection.
- **Hardware status:** `bench = 0` (simulated only).
