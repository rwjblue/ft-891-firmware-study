# Radio architecture and repository ecosystem

The **Yaesu FT-891** is a compact HF / 50 MHz amateur radio transceiver. Inside, it runs three separate processors, each with its own firmware image shipped together in Yaesu's December 2022 update package. This page gives the hardware mental model and explains how this repository fits alongside the other community tools.

## Three processors inside the FT-891

| Board | Menu `18-0x` label | Stock version (Dec 2022) | Processor | Decoded flash | Role in the radio |
| --- | --- | --- | --- | ---: | --- |
| **MAIN** | `18-01 MAIN` | `01-10` | Renesas H8SX/1653 (big-endian) | 393,216 B (384 KiB) | Runs the 16-task main loop and PANEL SCI5 link ([MAIN core architecture](main-architecture.md)), RF/PLL/DDS/TX-RX/CTCSS-DCS/ATAS/FC-50/scope ([MAIN RF & TX](main-rf-tx.md)), DSP SCI2 protocol & CW keyer ([MAIN DSP protocol](main-dsp-protocol.md)), VFO/memory/FRAM ([MAIN VFO & FRAM](main-vfo-memory.md)), menus/controls/meters ([MAIN controls & meters](main-controls.md)), and CAT ([MAIN CAT commands](cat.md)). |
| **PANEL** | `18-03 LCD` | `01-01` | Renesas H8SX/1653 (big-endian) | 393,216 B (384 KiB) | Scans front-panel buttons, rotary encoders, and ADC channel `AN0`, drives LEDs/backlight PWM, and renders MAIN's payloads to the 160×48 monochrome LCD ([PANEL 01-01 firmware](panel.md)). |
| **DSP** | `18-02 DSP` | `02-05` | Texas Instruments TMS320C674x (C6000, little-endian) | 262,144 B L2 RAM (124,180 B across 8 boot-table sections in `AH065_V0205.dat`) | Performs audio and IF digital signal processing (boot table decoded via `mise run study dsp`; C674x Ghidra pipeline documented in [Ghidra & decomp](ghidra-decomp.md)). |

```text
Front-panel keys / dials                Serial link                 Outbound requests
  & 160×48 monochrome LCD   ◄────────►  PANEL 01-01   ◄──────────►    MAIN 01-10    ──────────►  DSP 02-05
                                       (H8SX/1653)                   (H8SX/1653)                (TI C674x)
```

*Evidence note:* **PANEL `01-01`** is mapped end-to-end (`stock-binary`) in [PANEL 01-01 firmware](panel.md), and **MAIN `01-10`**'s 16-task main loop, interrupt table, CAT protocol ([MAIN CAT commands](cat.md)), SCI5 PANEL link, 54-opcode SCI2 DSP protocol & CW keyer ([MAIN DSP protocol](main-dsp-protocol.md)), VFO/memory/scan/FRAM layout ([MAIN VFO & FRAM](main-vfo-memory.md)), numbered menus/controls/meters ([MAIN controls & meters](main-controls.md)), and RF/PLL/DDS/TX-RX/CTCSS-DCS/ATAS/FC-50/scope hardware paths ([MAIN RF & TX](main-rf-tx.md)) are independently verified (`stock-binary`). **DSP `02-05`**'s boot table, L2 RAM sections, ISTP interrupt vectors, and C674x Ghidra export pipeline are verified (`stock-binary`) in [Ghidra & decomp](ghidra-decomp.md#dsp-02-05-boot-table-and-c674x-setup). All 277 functions in the [DSP snapshot](dsp.md) are named; naming does not establish complete decompilation or hardware behavior.

MAIN and PANEL share the same Renesas H8SX/1653 chip family and memory map (`0x000000`–`0x05ffff` flash, `0xff2000`–`0xffbfff` RAM, `0xffea00`–`0xfffeff` and `0xffff20`–`0xffffff` I/O registers), but they have **completely separate address spaces** — address `0x5a72` in MAIN and `0x5a72` in PANEL are unrelated code.

## How the community repositories fit together

This repository is designed to complement — not replace — earlier FT-891 reverse-engineering and flashing tools:

| Repository / Workspace | Visibility | What it owns |
| --- | --- | --- |
| **[ft891-internals](https://github.com/fventuri/ft891-internals)** | Public (upstream) | Foundational MAIN, PANEL and DSP research notes and the reference `decode_sfl.py` decoder. |
| **[891flash](https://github.com/fventuri/891flash)** | Public (upstream) | End-user patching, stacking, `.SFL` decoding/packing (`ft891patch`), custom logo tools (`ft891customlogo`), community mods (such as the voltmeter display), and radio flashing. |
| **`ft-891-firmware-study` (this repo)** | Public | Original study scripts, checked-in address maps (`data/map/`), aggregate progress snapshots (`data/progress/`), Ghidra setup/export automation, freestanding H8 C models and reconstructions verified in CPU simulation, and declarative `patch.toml` → `891flash` JSON patch building. Never distributes Yaesu files or flashes a radio. |
| **[ft-891-patches](https://github.com/rwjblue/ft-891-patches)** | Public | Checked-in original C/assembly patch source, `patch.toml` specs, host unit tests, H8SX simulator tests, and patch wishlist; hardware-verified general-interest patches are intended to be sent upstream via PR to [`fventuri/891flash`](https://github.com/fventuri/891flash) (see [Patch development workflow](patch-workflow.md)). |
| **Private decompilation export** (e.g., a separate private Git repo such as `ft-891-firmware-decomp`) | **Private** | Deterministic, generated Ghidra C output (`decomp/<BOARD>-<VERSION>/`), function indexes, call graphs, and string lists produced by `mise run decomp-export`. Never hand-edited and never published. |

## Public/private firmware pipeline

Every command in this repo separates **public original work** (in Git) from **private vendor-derived files** (kept strictly outside the study checkout):

```text
Private (your disk, outside this repo)               Public (this Git repo)
──────────────────────────────────────               ──────────────────────
Yaesu Dec 2022 ZIP (FT-891_Firmware_Update_2022_12.zip)
   │  mise run study inventory <zip>    ◄─────────── data/stock-2022-12.toml (SHA-256 digests)
   ▼
Encoded .SFL wrappers (MAIN / PANEL) + DSP .dat
   │  offline decode (ft891patch decode / decode_sfl.py)
   ▼
Decoded 393,216-byte .bin images (MAIN / PANEL)
   ├──► mise run study menus / functions / cat / cw-width
   ├──► mise run ghidra-project  ──► private .gpr/.rep (for interactive Ghidra)
   ├──► mise run decomp-export   ──► private decomp repo ──(aggregate counts only)──► data/progress/*.toml
   └──► mise run build-patch --image  ──► private 891flash JSON (adds stock expect bytes)
```

For exact input formats, how to decode `.SFL` files offline, and the five evidence categories, see [Inputs, provenance, evidence and glossary](sources.md).

## Four kinds of C and firmware artifacts in this project

Because several workflows involve C files or firmware outputs, it helps to keep four distinct categories separate:

1. **C behavioral models (`c/cw_width.c`):** Original C written to verify our understanding of stock logic via exhaustive differential tests in the H8SX CPU simulator. Not installed into a firmware update.
2. **Installable freestanding H8 C replacements (`c/voltmeter_display.c`, `c/panel_boot_h8.c`, `c/panel_title_h8.c`, `c/panel_legend_h8.c`, `c/panel_tiles_h8.c`, `c/panel_indicator_h8.c`):** Original C compiled to H8SX machine code and linked to fit exact stock ROM/ABI constraints, tested offline in H8 simulation.
3. **Private Ghidra auto-decompiled C (`mise run decomp-export`):** Generated study output (one `.c` file per discovered function) stored privately outside this repository so reverse engineers can read and diff stock control flow as `data/map/` grows.
4. **Declarative patch specs (`patch.toml` → `891flash` JSON):** Original build recipes turned into `891flash` patch JSON by `mise run build-patch`. Without `--image`, the JSON contains only your original bytes and stock fingerprints (safe to share); with `--image`, it adds `expect` bytes (the original stock firmware bytes checked before overwriting) and therefore stays private.

## Observed H8SX calling conventions and ABI

*For reverse engineers and patch authors:* Both MAIN and PANEL are analyzed in Ghidra using the H8SX module's `__stdcall` default (see [Ghidra & private decompilation](ghidra-decomp.md)). Stock Yaesu routines do **not** uniformly follow GCC's H8SX ABI:

- In MAIN `01-10`, the routine at `0x20ee` returns without restoring `ER3`, and `0x27256` does the same with `ER2`.
- In PANEL `01-01`, the caller at `0x585a` saves `ER1`–`ER3` around its indirect call and restores them at `0x587a`–`0x5882`; the entry at `0x5828` supplies `ER3` to that shared path without saving its incoming value, and `0x348e` also clobbers `ER4`.
- Renesas's documented compiler presets treat `ER3` as callee-saved, which disagrees with those stock call paths. For patch authors compiling freestanding C with GCC, any hook into stock firmware needs an assembly trampoline that explicitly preserves every live register and condition-code flag (`CCR`) expected by the stock caller (see [Patch specs](patch-specs.md#compiler-linker-and-abi-constraints)).
