# Patched-image H8SX stack simulation (`patch_sim/`)

Composes one or more `patch.toml` patches (supporting `place`, `hook`, `ptr`, `bytes`, `requires`, `conflicts`, and `[allocations]`), verifies zero flash/RAM/FRAM/erased-byte collisions, overlays the compiled regions onto a synthetic or real decoded stock H8SX image (`MAIN 01-10` and/or `PANEL 01-01`), and executes the **full patched image at its true flash addresses** in GNU H8 simulator (`h8300-elf-run --h8300sx`).

## What it tests

1. **Self-contained synthetic 3-patch stack (`--synthetic`, no firmware required):**
   - Assembles a mini H8SX stock image with erased cave/table space (`0x40000`+) and stacks 3 patches (`bus` with a `jmp` hook + erased pointer table, `consumer` registering `[[target.main.ptr]]` at `0x40008`, and `tail` with a `jsr` hook at `0x000040`).
   - Proves unregistered pass-through to stock, bus → pointer-table → consumer cave routing, separate `jsr` hook execution, and `ER5`/`ER6`/`ER7` preservation.
2. **Real stock MAIN `01-10` + PANEL `01-01` stacked execution (`--main <MAIN.bin> [--panel <PANEL.bin>] --patch <dir>...`):**
   - **MAIN ([`main_runner.s`](main_runner.s)):** loads the entire 384 KiB patched MAIN binary at `0x000000`–`0x05ffff`, injects boundary stubs only at unpatched external callees (refusing to overwrite any patched byte), and executes 5 real patched-stock scenarios:
     1. Unhooked key press (key 7) through real stock `key_dispatch_hook` (`0x00ce82`) → verifies pass-through to stock `key_press_dispatch`.
     2. `[F]` + `[A]` multi-press chord through real stock `key_dispatch_hook` (`0x00ce82`).
     3. `[F]` + `[CLAR]` multi-press chord through real stock `key_dispatch_hook` (`0x00ce82`).
     4. MULTI knob click through real stock `multi_knob_handler` (`0x00b902`).
     5. Operating-screen payload tail (`0x022f62`–`0x022fae`) on both RX and TX, verifying all stacked hooks (`0x022f62`, `0x022f6c`, `0x022f94`) execute in one pass and reporting `0xff253c..0xff253d`.
   - **PANEL ([`panel_runner.s`](panel_runner.s)):** loads the entire 384 KiB patched PANEL binary at `0x000000`–`0x05ffff` (keeping all stock ROM badge descriptors, `load_sprite_descriptor`, and `blit_sprite_7px` live) and executes real stock `draw_operating_screen` (`0x002496`) on RX and TX, verifying `draw_sub_display_area` → `draw_screen_overlays` → `lcd_flush` ordering, stack balance (`ER7`), and Page 4 (`0xff2776`) pixel output.

## What is proven vs. not proven

- **Proven (`cpu`):** multi-patch stack composition, zero flash/RAM/FRAM/hook/cave/ptr collisions, erased-slot validity, exact 24-bit `jmp`/`jsr`/`ptr` encoding, end-to-end execution through real stock trampolines into real linked caves, and `ER7` stack balance.
- **Not proven (`bench = 0`):** real-time hardware timing, physical FRAM endurance/writes, SCI5↔SCI4 serial timing, or live LCD appearance on an FT-891.

## How to run

```bash
# Self-contained 3-patch synthetic stack proof (no Yaesu firmware required):
mise -E h8 -E sim run test-patch-sim -- --synthetic

# Full patched-stack proof against decoded stock MAIN + PANEL binaries:
mise -E h8 -E sim run test-patch-sim \
  -- --main /path/to/AH065_M_V0110.bin \
     --panel /path/to/AH065_P_V0101.bin \
     --patch /path/to/patch-a --patch /path/to/patch-b

# Offline collision/metadata unit tests (no H8 tools or firmware required):
mise run test
```
