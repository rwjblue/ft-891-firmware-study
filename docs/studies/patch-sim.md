# Patched-image H8SX stack simulation (`patch_sim`)

This harness bridges static stock-firmware verification (`c/*.c` differential models) and real firmware patch stacks (`patch.toml` + `891flash` `.patch.json`). Rather than executing patches in isolation against mock stubs, [`ft891study/patchsim.py`](../../ft891study/patchsim.py) composes one or more patches onto a full 384 KiB decoded stock **MAIN `01-10`** and/or **PANEL `01-01`** binary (or a self-contained synthetic H8SX binary) and executes the **patched stock bytes and linked caves at their true flash addresses** in `h8300-elf-run --h8300sx`.

## What it checks

1. **Stack metadata & allocation safety:** enforces `requires`, `conflicts`, and non-overlapping `main_ram`, `panel_ram`, and `fram` ranges declared under `[allocations]`.
2. **Flash & symbol safety (`patch.toml` + `.patch.json`):** links every `[[target.<board>.place]]` at its exact cave address via `h8300-elf-ld --no-relax` (rejecting writable `.data`/`.bss`/common sections), validates exact `size`, resolves every `[[target.<board>.hook]]` (`jmp`/`jsr`) and `[[target.<board>.ptr]]` (32-bit big-endian pointer) to an even placed symbol, checks `over = "erased"` (`0xFF`) and `.patch.json` `expect` bytes against the base image, and rejects any byte-level flash overlap across the combined stack.
3. **End-to-end patched H8SX execution & cross-board piping:** overlays boundary stubs only at unpatched external callees (refusing to overwrite any byte touched by a patch), backs `fram_read_block`/`fram_write_block` with a persistent 32 KiB virtual FRAM buffer, executes multi-step MAIN scenarios (`key_dispatch_hook` `0x00ce82`, `multi_knob_handler` `0x00b902`, `panel_build_operating_payload` tail `0x022f62`–`0x022fae`, and `0x022280` with live stock `bin8_to_bcd` `0x02a6cc`), pipes MAIN's computed `0x20` wire bytes (`168..169` and `180..181`) directly into PANEL `draw_operating_screen` (`0x002496`) with live `lcd_flush` entry (`0x005a72` → `0x0083c6` + `0x005a76`), and verifies `ER7` stack balance, FRAM reboot persistence, behavioral assertions, callback ordering, and simultaneous Page 0 + Page 4 framebuffer coexistence without printing stock artwork.

## Verification

- **Engine & CLI:** [`ft891study/patchsim.py`](../../ft891study/patchsim.py), [`mise/tasks/test-patch-sim`](../../mise/tasks/test-patch-sim), [`tests/h8/patch_sim/README.md`](../../tests/h8/patch_sim/README.md).
- **Synthetic H8SX proof:** `mise -E h8 -E sim run test-patch-sim -- --synthetic` verifies a 4-patch stack (3 `patch.toml` patches + 1 `.patch.json` overlay) end-to-end with zero firmware required.
- **Offline CI coverage:** [`tests/test_patch_sim.py`](../../tests/test_patch_sim.py) (`mise run check`) verifies `patch.toml` and `.patch.json` parsing, `expect`-byte mismatch rejection, `requires`/`conflicts`, RAM/FRAM allocation overlap rejection, mixed flash overlap & non-erased byte rejection, and stub protection.
- **Hardware status:** `bench = 0` (simulated only).
