# FT-891 firmware study

We study the December 2022 firmware for the Yaesu FT-891. You can follow
the examples below without a radio, firmware files or programming experience.

- [How does the radio work?](docs/how-the-radio-works.md) Follow a filter
  change from the front panel to the speaker.
- [How we studied the FT-891](docs/how-we-studied-it.md) See how we used the
  manuals, an update and a virtual radio to check what the display tells us.

## What would you like to do?

| I want to… | Start here |
| --- | --- |
| Match `LCD VERSION` or an updater button to a chip and file | [Hardware and firmware names](docs/hardware.md) |
| Find a button or menu item | [Operator map](docs/studies/operator-map.md) · [CAT commands](docs/cat.md) |
| Help with a stock radio | [Compare CW receive width before and after a mode change](docs/studies/cw-width.md#receive-only-bench-card--still-open). No transmitting, resets or updates. |
| Compare stock and patched controls | [Browser simulator](https://ft891.n1rwj.com/simulator.html) · [Mod catalog](https://ft891.n1rwj.com/features.html) · [Local, terminal and scripted runs](sim/README.md) |
| Plan button shortcuts or portable Menu presets | [Presets editor](https://ft891.n1rwj.com/presets.html) · [Button presets (v1)](docs/configuration-presets.md) · [Portable presets (v2)](docs/configuration-presets-v2.md) |
| Understand a processor | [Architecture and connections](docs/architecture.md) · [MAIN](docs/main-architecture.md) · [PANEL](docs/panel.md) · [DSP](docs/dsp.md) |
| Check a finding or name a routine | [Status and open questions](docs/status.md) · [Evidence and inputs](docs/sources.md) · [Address map](docs/firmware-map.md) · [Private Ghidra analysis](docs/ghidra-decomp.md) |
| Develop a patch | [Workflow](docs/patch-workflow.md) · [Specs](docs/patch-specs.md) · [H8SX toolchain](docs/h8-toolchain.md) · [Patch sources and wishlist](https://github.com/rwjblue/ft-891-patches) |
| Contribute | [Setup and tasks](CONTRIBUTING.md) · [Project rules](AGENTS.md) · [Operator changelog](CHANGELOG.md) · [Development changelog](CHANGELOG.development.md) |

## Trying it without changing your radio

The browser simulator takes your own official December 2022 ZIP and runs MAIN
and PANEL locally. DSP replies and hardware inputs are simulated. A moving
meter or a changed filter setting is not a measurement of RF power or audio.
Examples of what we can check include [CW WIDTH](docs/studies/cw-width.md),
the [voltmeter renderer](docs/studies/voltmeter-c.md) and the
[PANEL startup display](docs/studies/panel-splash.md). Naming a function,
executing a test and observing hardware are [different kinds of evidence](docs/status.md).
See the [MAIN-only and paired MAIN + PANEL radio tests](docs/bench-2026-12-12.md), including both meters, shortcuts and CW WIDTH.

Have a Menu `18-01 MAIN` code? Open the [Version Decoder](https://ft891.n1rwj.com/decoder.html)
to see the recipe and what’s changed. Share the address bar after entering
a code or reading versions over CAT. No radio is needed to open a link.

The study CLI never connects to a radio. The separate
[Web Flasher](https://ft891.n1rwj.com/flash.html) **can** use a serial port
for backup, identification and programming via [891flash](https://github.com/fventuri/891flash).
Read the [bench prerequisites](docs/bench-playbook.md) and
[recovery limits](docs/recovery.md) first. Reinstalling stock firmware
requires working programming entry and won't restore saved settings.

## From a checkout

Follow [setup](CONTRIBUTING.md#setup) (`mise install` then `mise run setup`).
The [map and progress reports](docs/firmware-map.md#compare-the-node-reader)
now run offline on Node without Python. None of these commands needs a
radio, firmware, private repository or credentials:

```sh
mise run study progress         # live map counts alongside dated analysis snapshots
mise run study map --coverage   # sized flash spans, not percent understood
mise run check                  # offline checks used in CI
```

To examine your own permitted copy, follow the [input guide](docs/sources.md)
to verify the ZIP and set `MAIN` to the **decoded** MAIN image. Then try:

```sh
mise run study menus "$MAIN" --id 07-11
mise run study functions "$MAIN" --id 10
mise run study cw-width "$MAIN"
```

The first two look up the CW frequency display menu and WDH function. The
third checks the width tables, not the audio reaching the speaker.
Keep vendor files, decompiled code, disassembly, projects and personal
radio data [outside this checkout](CONTRIBUTING.md#public-vs-private-artifacts).

## Credits and license

This builds on Franco Venturi's [FT-891 internals](https://github.com/fventuri/ft891-internals)
and [891flash](https://github.com/fventuri/891flash). The
[FT-710 study](https://github.com/Reid-n0rc/FT-710_Firmware) inspired the
method, not the addresses. [MIT](LICENSE) covers our original code and notes,
not Yaesu material. Not affiliated with Yaesu.
