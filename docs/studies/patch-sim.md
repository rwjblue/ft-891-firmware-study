# Patched-image H8SX stack simulation (`patch_sim`)

This harness bridges static stock-firmware verification (`c/*.c` differential models) and real firmware patch stacks (`patch.toml`). Rather than executing patches in isolation against mock stubs, [`ft891study/patchsim.py`](../../ft891study/patchsim.py) composes one or more patches onto a full 384 KiB decoded stock **MAIN `01-10`** and/or **PANEL `01-01`** binary (or a self-contained synthetic H8SX binary) and executes the **patched stock bytes and linked caves at their true flash addresses** in `h8300-elf-run --h8300sx`.

## What it checks

1. **Stack metadata & allocation safety:** enforces `requires`, `conflicts`, and non-overlapping `main_ram`, `panel_ram`, and `fram` ranges declared under `[allocations]`.
2. **Flash & symbol safety:** links every `[[target.<board>.place]]` at its exact cave address via `h8300-elf-ld --no-relax` (rejecting writable `.data`/`.bss`/common sections), validates exact `size`, resolves every `[[target.<board>.hook]]` (`jmp`/`jsr`) and `[[target.<board>.ptr]]` (32-bit big-endian pointer) to an even placed symbol, verifies every `over = "erased"` region lands on `0xFF`, and rejects any byte-level flash overlap across the stack.
3. **End-to-end patched H8SX execution:** overlays boundary stubs only at unpatched external callees (refusing to overwrite any byte touched by a patch) and executes real stock entry points (`key_dispatch_hook` `0x00ce82`, `multi_knob_handler` `0x00b902`, `panel_build_operating_payload` tail `0x022f62`–`0x022fae`, and PANEL `draw_operating_screen` `0x002496` with live stock ROM sprite tables and blitters), verifying `ER7` stack balance, unhooked pass-through, stacked hook coexistence, and display/payload outputs.

## Verification

- **Engine & CLI:** [`ft891study/patchsim.py`](../../ft891study/patchsim.py), [`mise/tasks/test-patch-sim`](../../mise/tasks/test-patch-sim), [`tests/h8/patch_sim/README.md`](../../tests/h8/patch_sim/README.md).
- **Synthetic H8SX proof:** `mise -E h8 -E sim run test-patch-sim -- --synthetic` verifies a 3-patch stack (`bus` + `consumer` + `tail`) end-to-end with zero firmware required.
- **Offline CI coverage:** [`tests/test_patch_sim.py`](../../tests/test_patch_sim.py) (`mise run check`) verifies spec parsing, `requires`/`conflicts`, RAM/FRAM allocation overlap rejection, flash overlap & non-erased byte rejection, and stub protection.
- **Hardware status:** `bench = 0` (simulated only).
