# Patched-image H8SX stack simulation (`patch_sim/`)

Composes one or more `patch.toml` patches (`place`, `hook`, `ptr`, `bytes`, `requires`, `conflicts`, `[allocations]`) and/or `891flash` `.patch.json` patches (with `expect`-byte checks), verifies zero flash/RAM/FRAM/erased-byte collisions, overlays the compiled regions onto a synthetic or real decoded stock H8SX image (`MAIN 01-10` and/or `PANEL 01-01`), and executes the **full patched image at its true flash addresses** in GNU H8 simulator (`h8300-elf-run --h8300sx`).

## What it tests

1. **Self-contained synthetic 4-patch stack (`--synthetic`, no firmware required):**
   - Assembles a mini H8SX stock image with erased cave/table space (`0x40000`+) and stacks 3 `patch.toml` patches (`bus` with a `jmp` hook + erased pointer table, `consumer` registering `[[target.main.ptr]]` at `0x40008`, `tail` with a `jsr` hook at `0x000040`) plus a 4th `891flash`-format `.patch.json` overlay hooking `0x000080`.
   - Proves unregistered pass-through to stock, bus → pointer-table → consumer cave routing, separate `jsr` hook execution, `.patch.json` `expect`-checked coexistence, and `ER5`/`ER6`/`ER7` preservation.
2. **Real stock MAIN `01-10` + PANEL `01-01` stacked execution (`--main <MAIN.bin> [--panel <PANEL.bin>] --patch <dir-or-json>...`):**
   - **MAIN ([`main_runner.s`](main_runner.s)):** loads the entire 384 KiB patched MAIN binary at `0x000000`–`0x05ffff`, backs `fram_read_block` (`0x00379c`) / `fram_write_block` (`0x00387c`) with a persistent 32 KiB virtual FRAM buffer, injects boundary stubs only at unpatched external callees (refusing to overwrite any patched byte), and executes 7 multi-step behavioral scenarios:
     1. Unhooked key press (key 7) through real stock `key_dispatch_hook` (`0x00ce82`) → verifies pass-through to stock `key_press_dispatch`.
     2. `[F]` hold ergonomics & Shift preview (`key-bus` + `f_preview` consumers): live `>= 250 ms` Shift-preview labels at `0x022f62`, 1.0 s → 2.0 s hold extension, quiet preview release cancel, and 2.0 s stock long-hold pass-through.
     3. `menu-favorites` end-to-end FRAM round-trip: long-hold `[A]` in Menu browse persists to virtual FRAM `0x5800..0x5803`, survives simulated reboot (RAM cache wipe), and `[F]+[A]` recalls the saved menu index from FRAM.
     4. `softkey-pages` end-to-end FRAM round-trip: `[F]+[CLAR]` swaps `soft_key_assignments` (`0xff8cee`–`0xff8cf0`) to Page 1 (`10, 12, 3`), persists to virtual FRAM `0x5807..0x580e`, survives simulated reboot, and a second `[F]+[CLAR]` restores Page 0 (`1, 2, 3`).
     5. `idle-multi` Dial 1 (plain idle MULTI CW) + Dial 2 (`[F]` + MULTI CW editing Menu `16-01` + suppressing `[F]` release + rendering its live menu toast via `0x022f6c`).
     6. Operating-screen payload tail (`0x022f62`–`0x022fae`) on RX and TX, capturing `0xff253c..0xff253d`.
     7. Operating-screen frame-stage hook (`0x022280`) with live stock `bin8_to_bcd` (`0x02a6cc`) on 13.8 V (`138`), capturing `0xff2548..0xff2549`.
   - **PANEL ([`panel_runner.s`](panel_runner.s)):** receives MAIN's actual computed `0x20` wire bytes (`0xff253c..0xff253d` → `0xff2a03..0xff2a04`, `0xff2548..0xff2549` → `0xff2a0f..0xff2a10`), loads the entire 384 KiB patched PANEL binary at `0x000000`–`0x05ffff` (keeping stock ROM sprite descriptors, `load_sprite_descriptor`, `blit_sprite_7px`, and `lcd_flush` entry `0x005a72` live while stubbing `watchdog` `0x0083c6` and flush continuation `0x005a76`), and executes `draw_operating_screen` (`0x002496`) across RX, TX, and non-operating screen tag (`0x40`). Verifies ordered callbacks, `ER7` stack balance, zero Page 0 `[0..140)` spill, and simultaneous Page 0 (`voltmeter`) + Page 4 (`dual-tx-meter`) coexistence without ever emitting stock framebuffer artwork.

## What is proven vs. not proven

- **Proven (`cpu`):** multi-patch stack composition across `patch.toml` and `891flash` `.patch.json`, zero flash/RAM/FRAM/hook/cave/ptr collisions, `expect`/erased-slot validity, exact 24-bit `jmp`/`jsr`/`ptr` encoding, multi-step behavioral flows with persistent virtual FRAM, cross-board MAIN → PANEL `0x20` wire piping, simultaneous Page 0 + Page 4 coexistence, and `ER7` stack balance.
- **Not proven (`bench = 0`):** real-time hardware timing, physical FRAM electrical/SPI writes, SCI5↔SCI4 serial timing, or live LCD appearance on an FT-891.

## How to run

```bash
# Self-contained 4-patch synthetic stack proof (no Yaesu firmware required):
mise -E h8 -E sim run test-patch-sim -- --synthetic

# Full patched-stack proof against decoded stock MAIN + PANEL binaries
# (mixing patch.toml directories and 891flash .patch.json files):
mise -E h8 -E sim run test-patch-sim \
  -- --main /path/to/AH065_M_V0110.bin \
     --panel /path/to/AH065_P_V0101.bin \
     --patch /path/to/patch-a \
     --patch /path/to/ft891_voltmeter.patch.json

# Offline collision/metadata unit tests (no H8 tools or firmware required):
mise run test
```
