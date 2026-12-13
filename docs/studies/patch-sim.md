# Patched-image H8SX stack simulation (`patch_sim`)

[`ft891study/patchsim.py`](../../ft891study/patchsim.py) applies one or more
patches to a decoded 384 KiB MAIN `01-10` or PANEL `01-01` image, or both.
`h8sx_elf_run` then executes the patched instructions and new code at their
flash addresses. You can also run a synthetic image without firmware.

## What it checks

1. **Stack metadata & allocation safety:** enforces `requires`, `conflicts`, and non-overlapping `main_ram`, `panel_ram`, and `fram` ranges declared under `[allocations]`.
2. **Flash & symbol safety (`patch.toml` + `.patch.json`):** links every `[[target.<board>.place]]` at its exact cave address via `h8300-elf-ld --no-relax` (rejecting writable `.data`/`.bss`/common sections), validates exact `size`, resolves every `[[target.<board>.hook]]` (`jmp`/`jsr`) and `[[target.<board>.ptr]]` (32-bit big-endian pointer) to an even placed symbol, checks `over = "erased"` (`0xFF`) and `.patch.json` `expect` bytes against the base image, and rejects any byte-level flash overlap across the combined stack.
3. **End-to-end patched H8SX execution & cross-board piping:** overlays boundary stubs only at unpatched external callees (refusing to overwrite any byte touched by a patch), backs `fram_read_block`/`fram_write_block` with a persistent 32 KiB virtual FRAM buffer, executes generic MAIN/PANEL hook & callback ordering scenarios (`ER7` stack balance, unhooked key pass-through, `panel_stage_operating_frame`, and Page 0/Page 4 coexistence without printing stock artwork). Per-patch behavioral acceptance assertions live in declarative `.sim.toml` scripts (`mise run sim-script`) and `ft-891-patches`'s dual-MCU suites.

## Verification

- **Engine & CLI:** [`ft891study/patchsim.py`](../../ft891study/patchsim.py), [`mise/tasks/test-patch-sim`](../../mise/tasks/test-patch-sim), [`tests/h8/patch_sim/README.md`](../../tests/h8/patch_sim/README.md).
- `mise run test-patch-sim --synthetic` runs three `patch.toml` patches and one `.patch.json` overlay together on the built-in `h8sx_elf_run` simulator.
- **Offline CI coverage:** [`tests/test_patch_sim.py`](../../tests/test_patch_sim.py) (`mise run check`) verifies `patch.toml` and `.patch.json` parsing, `expect`-byte mismatch rejection, `requires`/`conflicts`, RAM/FRAM allocation overlap rejection, mixed flash overlap & non-erased byte rejection, and stub protection.
- **[Patched radio](../bench-2026-12-12.md):** The operator tested specific features in a paired MAIN + PANEL build, not this synthetic stack or every patch combination. The model above was tested in simulation.
