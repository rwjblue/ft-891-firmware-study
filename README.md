# FT-891 firmware study

Which processor owns a control on the Yaesu FT-891? When its display changes, did the stored setting change too? This is a study of **stock MAIN 01-10, DSP 02-05 and PANEL (LCD) 01-01**. It is not a flasher or a collection of patched images.

Start with the [operator's map](docs/operator-map.md). It connects the English Operating Manual to 159 numbered settings and 44 front-panel function records in MAIN. The [first case study](docs/cw-width.md) follows CW WIDTH from the WDH and NAR controls to the numbers MAIN can report. Two firmware tables agree on all 17 widths. That does **not** establish what bandwidth the physical DSP applies.

**Looking for C that goes into a firmware update?** [Our voltmeter renderer](c/voltmeter_display.c) compiles to the 206 display-code bytes in a byte-identical reproduction of the community PANEL update. [Build and verify the MAIN/PANEL pair](docs/c-source.md) privately; this repo never writes to a device. The separate [CW width reconstruction](c/cw_width.c) is tested in H8 simulation and isn't installed by the voltmeter update.

The [PANEL startup display study](docs/panel-splash.md) rebuilds two stock graphics responsibilities in H8 C. Its offline test executes two finished PANEL updates through the unchanged caller: one reproduces stock, the other draws `N1RWJ` until the operating display takes over. The pair can be saved privately after verification; neither file has been tested on a radio.

## Try it

Install [mise](https://mise.jdx.dev/), Git and a host C compiler. From a checkout:

```sh
mise trust
mise install
mise run check
```

This runs the same checks as CI with synthetic inputs. No radio, vendor downloads, emulator, or serial port needed.

Browse the checked-in [MAIN and PANEL firmware map](docs/firmware-map.md) or run `mise run study map --coverage` without an image.

For a private copy of [Yaesu's December 2022 ZIP](docs/sources.md):

```sh
mise run study inventory ~/Downloads/FT-891_Firmware_Update_2022_12.zip
```

The report checks the ZIP fingerprint and the three firmware members separately. It does not extract the archive or run the Windows updater.

If you have a decoded stock MAIN image you are permitted to study, keep it outside the checkout:

```sh
MAIN=/path/to/AH065_M_V0110.bin
mise run study menus "$MAIN" --id 07-11
mise run study functions "$MAIN" --id 10
mise run study cw-width "$MAIN"
```

```text
07-11  MODE CW     CW FREQ DISPLAY       MAIN 0x14124  OM p. 52
10  WDH           MAIN 0x05b74
```

Omit `--id` for a complete local index. The offsets in those lines locate **labels**, not routines. Image commands require the decoded MAIN SHA-256, not just the right filename. See [inputs and sources](docs/sources.md) for the distinction between the ZIP, SFL and decoded image; [contributing](CONTRIBUTING.md) covers the optional H8 disassembler and manual cross-check.

On macOS and Linux, `mise install` includes [Ghidra for MAIN, DSP and PANEL](CONTRIBUTING.md#ghidra-for-main-dsp-and-panel) and a JDK. Run `mise run test-ghidra` without firmware, or use `mise run ghidra-project` to prepare a private MAIN or PANEL project for `mise exec -- ghidraRun`. For one C file per function, see [private decompilation export](CONTRIBUTING.md#export-decompiled-c-privately).

To build an original MAIN or PANEL change, [write a patch spec](docs/c-source.md#build-a-patch-from-a-spec) and run `mise run build-patch`. The output is 891flash JSON, not a radio update.

## Related work and license

- [FT-891 Internals](https://github.com/fventuri/ft891-internals) documents earlier hardware and firmware research. [891flash](https://github.com/fventuri/891flash) owns community patch and update tooling; this repo doesn't duplicate that work.
- The [FT-710 firmware study](https://github.com/Reid-n0rc/FT-710_Firmware) is a useful precedent, not a source of addresses or processor assumptions for this radio.
- [Changelog](CHANGELOG.md) · [MIT license](LICENSE) for the original study code and notes. The [local GNU simulator patch](mise/sim-single-register.patch) is GPL-3.0-or-later. Not affiliated with Yaesu. No Yaesu firmware, manual, graphics, or disassembly is distributed here.
