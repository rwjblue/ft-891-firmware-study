# Radio architecture and repository ecosystem

New to the FT-891? [Follow a single knob turn](how-the-radio-works.md) first.
This reference covers the three processors, their connections and the tools we
use to study the December 2022 update. For the reasoning behind the maps, see
[How we studied the FT-891](how-we-studied-it.md).

## Three processors inside the FT-891

Use [Hardware and firmware names](hardware.md) to match a version menu or
updater button to a board, part number and file.

| Board | Menu `18-0x` label | Stock version (Dec 2022) | Processor | Decoded image | Role in the radio |
| --- | --- | --- | --- | ---: | --- |
| **MAIN** | `18-01 MAIN VERSION` | `01-10` | Renesas H8SX/1653R | 393,216 B (384 KiB), big-endian | Runs the 16-task main loop and PANEL SCI5 link ([MAIN core architecture](main-architecture.md)), RF/PLL/DDS/TX-RX/CTCSS-DCS/ATAS/FC-50/scope ([MAIN RF & TX](main-rf-tx.md)), DSP SCI2 protocol & CW keyer ([MAIN DSP protocol](main-dsp-protocol.md)), VFO/memory/FRAM ([MAIN VFO & FRAM](main-vfo-memory.md)), menus/controls/meters ([MAIN controls & meters](main-controls.md)), and CAT ([MAIN CAT commands](cat.md)). |
| **PANEL** | `18-03 LCD VERSION` | `01-01` | Renesas H8SX/1653R | 393,216 B (384 KiB), big-endian | Scans front-panel buttons, rotary encoders, and ADC channel `AN0`, drives LEDs/backlight PWM, and renders MAIN's payloads to the 160×48 monochrome LCD ([PANEL 01-01 firmware](panel.md)). |
| **DSP** | `18-02 DSP VERSION` | `02-05` | Texas Instruments TMS320C6746 (C674x) | 262,144 B L2 RAM, little-endian (124,180 B across 8 boot-table sections in `AH065_V0205.dat`) | Performs audio and IF digital signal processing (boot table decoded via `mise run study dsp`; C674x Ghidra pipeline documented in [Ghidra & decomp](ghidra-decomp.md)). |

```text
Keys, encoders      PANEL 01-01        MAIN 01-10       DSP 02-05
LCD, LEDs       ⇄   (H8SX/1653)  ⇄    (H8SX/1653)  ⇄   (TI C674x)
                                   ↕       ↕       ↕
                                  CAT    FRAM    RF controls
```

These are control links. MAIN sends display fields to PANEL and receives key and encoder reports. It sends commands and polls to DSP and receives acknowledgments and replies. See the [MAIN–PANEL protocol](main-panel-protocol.md), [PANEL frame study](studies/panel-frame20.md), [MAIN–DSP protocol](main-dsp-protocol.md), [DSP analysis](dsp.md) and [evidence limits](status.md).

MAIN and PANEL share the same Renesas H8SX/1653 chip family and memory map (`0x000000`–`0x05ffff` flash, `0xff2000`–`0xffbfff` RAM, `0xffea00`–`0xfffeff` and `0xffff20`–`0xffffff` I/O registers), but they have **completely separate address spaces** — address `0x5a72` in MAIN and `0x5a72` in PANEL are unrelated code.

## How the community repositories fit together

This repository is designed to complement — not replace — earlier FT-891 reverse-engineering and flashing tools:

| Repository / Workspace | Visibility | What it owns |
| --- | --- | --- |
| **[ft891-internals](https://github.com/fventuri/ft891-internals)** | Public (upstream) | Foundational MAIN, PANEL and DSP research notes and the reference `decode_sfl.py` decoder. |
| **[891flash](https://github.com/fventuri/891flash)** | Public (upstream) | End-user patching, stacking, `.SFL` decoding/packing (`ft891patch`), custom logo tools (`ft891customlogo`), community mods (such as the voltmeter display), and radio flashing. |
| **`ft-891-firmware-study` (this repo)** | Public | Original study scripts, checked-in address maps (`data/map/`), aggregate progress snapshots (`data/progress/`), Ghidra setup/export automation, freestanding H8 C models and reconstructions verified in CPU simulation, and declarative `patch.toml` → `891flash` JSON patch building. The CLI is offline with respect to radio hardware. The [Web Flasher](https://ft891.n1rwj.com/flash.html) embeds a [pinned 891flash engine](../data/891flash-web.toml) and can talk to a radio. |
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
Encoded .SFL wrappers (MAIN / PANEL)     DSP .dat → study dsp --decode → 256 KiB L2 image for Ghidra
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
4. **Declarative patch specs (`patch.toml` → `891flash` JSON):** Original build recipes turned into `891flash` patch JSON by `mise run build-patch`. The [default build](patch-specs.md#running-build-patch-public-vs-private-json) omits stock bytes. Both `--image` and `--stackable` produce private JSON with `expect` preconditions.

## Observed H8SX calling conventions and ABI

*For reverse engineers and patch authors:* Both MAIN and PANEL are analyzed in Ghidra using the H8SX module's `__stdcall` default (see [Ghidra & private decompilation](ghidra-decomp.md)). Stock Yaesu routines do **not** uniformly follow GCC's H8SX ABI:

- In MAIN `01-10`, the routine at `0x20ee` returns without restoring `ER3`, and `0x27256` does the same with `ER2`.
- In PANEL `01-01`, the caller at `0x585a` saves `ER1`–`ER3` around its indirect call and restores them at `0x587a`–`0x5882`; the entry at `0x5828` supplies `ER3` to that shared path without saving its incoming value, and `0x348e` also clobbers `ER4`.
- Renesas's documented compiler presets treat `ER3` as callee-saved, which disagrees with those stock call paths. For patch authors compiling freestanding C with GCC, any hook into stock firmware needs an assembly trampoline that explicitly preserves every live register and condition-code flag (`CCR`) expected by the stock caller (see [Patch specs](patch-specs.md#compiler-linker-and-abi-constraints)).
