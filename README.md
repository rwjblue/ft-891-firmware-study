# FT-891 firmware study

An open-source, reproducible reverse-engineering study of the **Yaesu FT-891** amateur radio transceiver's stock firmware (December 2022 release: **MAIN `01-10`**, **PANEL/LCD `01-01`**, and **DSP `02-05`**). It maps front-panel controls to firmware internals, builds checked-in address maps and Ghidra tooling, reconstructs selected firmware routines in original freestanding C verified in CPU simulation, and builds declarative [`891flash`](https://github.com/fventuri/891flash) patches.

*Live WebAssembly showcase, simulator & `891flash`-powered Web Flasher:* Try **Stock vs. the Recommended Pack** live in your browser at **[ft891.n1rwj.com](https://ft891.n1rwj.com/)** (or run `mise run sim-web` locally) — drop your own official Yaesu `.ZIP` update directly; everything decodes, simulates, backs up FRAM read-only, and prepares images 100% locally in your browser.

*Public/private boundary:* No Yaesu firmware, manuals, graphics, disassembly, or decompiled C are distributed here, and the CLI/Python study tools never contact a radio. The hosted [`flash.html`](https://ft891.n1rwj.com/flash.html) page embeds Franco Venturi’s [891flash](https://github.com/fventuri/891flash) WebSerial engine at Pages build time (keeping live browser erase/write gated pending bench verification); see [MAIN/PANEL recovery limits](docs/recovery.md) before flashing hardware. A stock reinstall depends on working programming entry and does not restore FRAM.

*How this project feeds radio patches:* The plan across three repositories is to **map and verify stock firmware here** (`ft-891-firmware-study`), **develop and test original C/assembly patches (and track the wishlist) in [rwjblue/ft-891-patches](https://github.com/rwjblue/ft-891-patches)**, and **upstream hardware-verified general-interest patches via pull request to [fventuri/891flash](https://github.com/fventuri/891flash)** so FT-891 owners can flash and stack mods from one place (see [Patch development workflow](docs/patch-workflow.md)).

## Choose your path

| Who you are | Start here |
| --- | --- |
| **Curious FT-891 owner** | [Live browser simulator](https://ft891.n1rwj.com/) · [Radio architecture](docs/architecture.md) · [Front-panel & menu map](docs/studies/operator-map.md) · [Hardware bench playbook](docs/bench-playbook.md) |
| **Software developer / newcomer** | [Virtual simulator & TUI (`sim/`)](sim/README.md) · [Radio & repo architecture](docs/architecture.md) · [Decompilation progress & confidence](docs/status.md) · [Inputs, evidence & glossary](docs/sources.md) |
| **Reverse engineer (Ghidra & maps)** | [Decompilation progress](docs/status.md) · [Firmware address map](docs/firmware-map.md) · [Ghidra & private decompilation](docs/ghidra-decomp.md) |
| **Firmware patch author (H8 C / asm)** | [Patch development workflow](docs/patch-workflow.md) · [ft-891-patches (source & wishlist)](https://github.com/rwjblue/ft-891-patches) · [Virtual simulator & `.sim.toml` runner](sim/README.md) · [H8SX toolchain & CPU sim](docs/h8-toolchain.md) · [Patch specs (`patch.toml` → 891flash JSON)](docs/patch-specs.md) |
| **Contributor / AI agent** | [Contributing & task matrix](CONTRIBUTING.md) · [AGENTS.md](AGENTS.md) |

## Hardware & decompilation status at a glance

The FT-891 runs **three separate processors** ([architecture overview](docs/architecture.md)). Run `mise run study progress` without firmware to inspect live map counts and milestone metrics; see **[Decompilation progress, coverage & confidence](docs/status.md)** for subsystem details.

| Board | Menu `18-0x` | Processor | Mechanical decompile | Functions named | Hardware `bench` verified |
| --- | --- | --- | ---: | ---: | ---: |
| **MAIN `01-10`** | `18-01 MAIN` | Renesas H8SX/1653 (384 KiB) | 1,352 / 1,352 ok (100%) | **1,352 / 1,352 (100%)** ([architecture](docs/main-architecture.md) · [RF/TX/tuners](docs/main-rf-tx.md) · [DSP/CW](docs/main-dsp-protocol.md) · [VFO/FRAM](docs/main-vfo-memory.md) · [controls](docs/main-controls.md) · [CAT](docs/cat.md)) | None yet |
| **PANEL `01-01`** | `18-03 LCD` | Renesas H8SX/1653 (384 KiB) | 169 / 169 ok (100%) | **169 / 169 (100%)** ([docs/panel.md](docs/panel.md)) | None yet |
| **DSP `02-05`** | `18-02 DSP` | TI TMS320C674x (256 KiB L2) | 277 / 277 ok (100%) | **277 / 277 (100%)** ([docs/dsp.md](docs/dsp.md)) | None yet |

## Case studies & evidence status

Every claim carries an explicit [evidence level](docs/sources.md#evidence-levels) (`upstream`, `manual`, `stock-binary`, `cpu`, or `bench`):

| Study | What it explores (plain English) | Strongest evidence | Usable on a radio today? |
| --- | --- | --- | --- |
| **[Operator map](docs/studies/operator-map.md)** | Connects the English Operating Manual to all 159 numbered menu settings and 44 front-panel functions in MAIN. | `stock-binary` / `manual` | Read-only reference |
| **[CW WIDTH across mode switches](docs/studies/cw-width.md)** | Checks whether Morse receive filter width (`WDH`/`NAR`) survives `CW → SSB → CW` via stock tables and a C behavioral model ([`c/cw_width.c`](c/cw_width.c)). | `cpu` (H8SX simulator) | Open 2-minute receive-only bench test on stock radios |
| **[Voltmeter display in C](docs/studies/voltmeter-c.md)** | Compiles original freestanding C ([`c/voltmeter_display.c`](c/voltmeter_display.c)) to the exact 206 display-code bytes of the community PANEL voltmeter mod. | `cpu` (H8SX simulator) | Use [891flash](https://github.com/fventuri/891flash) to flash |
| **[PANEL startup display](docs/studies/panel-splash.md)** | Rebuilds stock 160×48 LCD startup/legend routines in freestanding H8 C (`baseline` + `N1RWJ` callsign) and runs finished `.SFL` decodes in simulation. | `cpu` (H8SX simulator) | Untested on hardware; use `891flash`'s `ft891customlogo` for custom logos |

## Try it

### 1. Without firmware or a radio (offline CI checks)

Install [mise](https://mise.jdx.dev/), Git, `make`, and a host C/C++ compiler (Xcode Command Line Tools on macOS). `mise install` also fetches Ghidra 12.2 + JDK 25 (~500+ MB) and builds Ghidra's native decompiler on macOS / Linux ARM64.

```sh
mise trust
mise install
mise run check             # tests, lint, format, public-file check (synthetic inputs)
mise run study progress    # offline progress report across MAIN, PANEL and DSP
mise run study map --coverage
mise run test-ghidra       # synthetic headless Ghidra smoke tests (H8SX + C674x)
```

### 2. With your own private copy of Yaesu's December 2022 firmware

Keep all Yaesu files **outside** this repository. First verify your ZIP without extracting it:

```sh
mise run study inventory ~/Downloads/FT-891_Firmware_Update_2022_12.zip
```

Commands that read MAIN or PANEL internals expect **decoded 393,216-byte `.bin` images** unpacked from Yaesu's `.SFL` wrappers (see [Decoding local MAIN, PANEL, and DSP images](docs/sources.md#decoding-local-main-panel-and-dsp-images) for the offline decode commands):

```sh
MAIN=/path/to/AH065_M_V0110.bin
PANEL=/path/to/AH065_P_V0101.bin

mise run study menus "$MAIN" --id 07-11
mise run study functions "$MAIN" --id 10
mise run study cw-width "$MAIN"
```

```text
07-11  MODE CW     CW FREQ DISPLAY       MAIN 0x14124  OM p. 52
10  WDH           MAIN 0x05b74
```

To open MAIN or PANEL in Ghidra with the checked-in map, typed I/O registers, and inline jump tables already applied, run `mise run ghidra-project MAIN "$MAIN" "$HOME/ft891-main"` (or see [Ghidra & private decompilation](docs/ghidra-decomp.md) for per-function C export). To build an original patch spec into `891flash` JSON, see [Patch specs](docs/patch-specs.md).

## Ecosystem & license

- **[ft891-internals](https://github.com/fventuri/ft891-internals)** — foundational hardware/firmware notes and `decode_sfl.py`.
- **[ft-891-patches](https://github.com/rwjblue/ft-891-patches)** — companion repository for original C/assembly patch sources, tests, and the operator [wishlist](https://github.com/rwjblue/ft-891-patches/issues?q=is%3Aissue+is%3Aopen+label%3Awishlist), targeting upstream PRs to `891flash` once hardware-verified.
- **[891flash](https://github.com/fventuri/891flash)** — community patching, `.SFL` packing, custom logos, and radio flashing (not duplicated here).
- **Private decompilation export** (separate private repo, never public) — deterministic Ghidra C output generated from this repo's maps via `mise run decomp-export`.
- **[FT-710 firmware study](https://github.com/Reid-n0rc/FT-710_Firmware)** — methodological precedent, not a source of FT-891 addresses or processor assumptions.
- [Changelog](CHANGELOG.md) · [MIT license](LICENSE) for all original study code, simulator, and notes. Not affiliated with Yaesu.
