# FT-891 hardware and firmware names

**`18-03 LCD VERSION` shows the PANEL firmware version.** Yaesu's updater
calls the same target `Panel CPU`. We use **PANEL** for the front panel
and **LCD** for its screen. There's no fourth firmware image.

## From the radio to the updater

Hold **F** to open the menu, then turn **MULTI** to see the installed versions.
The buttons in Yaesu's YFSW023 updater name the processors.

| Radio menu | Updater button | Board |
| --- | --- | --- |
| `18-01 MAIN VERSION` | `Main CPU` | MAIN Unit |
| `18-02 DSP VERSION` | `DSP` | DSP Unit |
| `18-03 LCD VERSION` | `Panel CPU` | PANEL Unit |

Yaesu's [Firmware Update Manual, 2212-C](https://www.yaesu.com/FileLibraryF/BB2B47AE-1018-01AF-FAE48FDCB1919193/FT-891_Firmware_Ver_Up_Manual_ENG_2212-C.pdf#page=2)
calls the firmware `MAIN`, `DSP` and `LCD(Panel)` (p. 2). See pp. 5, 8 and
10–11 for the buttons and the [Operating Manual, 1611A-BO-2](https://www.yaesu.com/FileLibraryF/4CB893D7-1018-01AF-FA97E9E9AD48B50C/FT-891_OM_ENG_EH065H201_1611A-BO-2.pdf#page=57),
printed p. 55, for the menu labels.

## December 2022 files

We use **MAIN**, **DSP** and **PANEL** as shorthand for the three update
targets. These versions come from the [bundle we study](../data/stock-2022-12.toml),
`FT-891_Firmware_Update_2022_12.zip`. They aren't necessarily the latest
versions or the ones installed on your radio.

| Target | Version | Firmware file |
| --- | --- | --- |
| MAIN | `01-10` | `AH065_M_V0110.SFL` |
| DSP | `02-05` | `AH065_V0205.dat` |
| PANEL | `01-01` | `AH065_P_V0101.SFL` |

The **Files** and **Updates** tabs on [Yaesu's FT-891 page](https://www.yaesu.com/product-detail.aspx?CatName=HF+Transceivers%2FAmplifiers&Model=FT-891)
label the ZIP `Main`, `DSP` and `Panel`. The [update information](https://www.yaesu.com/FileLibraryF/BB2B47AE-1018-01AF-FAE48FDCB1919193/FT-891%20Update%20Firmware%20Information%2012-26-22.pdf#page=1)
(p. 1) dates `MAIN` and `DSP` to December 26, 2022. It lists `Panel` from
September 6, 2017. That older version is part of the same ZIP.

## Which chip runs each program?

A **Unit** is a board. The **processor** is a chip on it. **Firmware** is
the program the chip runs. These are the three boards with updates in this
bundle, not every board in the radio.

| Board and schematic ref. | Manufacturer and part | Parts list |
| --- | --- | --- |
| MAIN Unit Q1022 | Renesas `R5F61653RN50FPV` | MAIN-23 |
| DSP Unit Q6007 | Texas Instruments `TMS320C6746EZWT3` | DSP-5 |
| PANEL Unit Q7004 | Renesas `R5F61653RN50FPV` | PANEL-4 |

Page codes are from Yaesu's *FT-891 Technical Supplement*, EH065H90D (2017).

- **MAIN and PANEL** each have their own **MCU** (microcontroller unit):
  a **CPU** (central processing unit), memory and peripherals on one chip.
  We shorten [Renesas H8SX/1653R](https://www.renesas.com/en/document/mah/h8sx1658r-group-h8sx1658m-group-hardware-manual#page=41)
  to H8SX/1653. Same part number, separate address spaces: address zero
  on each chip points to the start of its own flash. Each `.SFL` decodes
  to a **384 KiB big-endian** image.
  The programs control different hardware and aren't interchangeable.
- **DSP** is a **digital signal processor** in [TI's C674x family](https://www.ti.com/lit/ds/symlink/tms320c6746.pdf).
  The `.dat` update file is a 124,260-byte [boot table](ghidra-decomp.md#dsp-02-05-boot-table-and-c674x-setup).
  We place its eight sections in a **256 KiB little-endian** image of L2 RAM
  for analysis. That image isn't an update file.

Sizes and byte orders describe these [decoded images](sources.md#decoding-local-main-panel-and-dsp-images), not every chip variant.

## Who does what?

**PANEL** reads the keys and knobs and draws the display. **MAIN**
coordinates the radio. When you [turn MULTI with WIDTH selected](how-the-radio-works.md#turn-multi-with-width-selected),
MAIN interprets the turn, tells PANEL which width to show and asks **DSP**
to change the filter. DSP filters the received signal and recovers the
audio. The PANEL processor doesn't handle that audio.

See [architecture](architecture.md) for the connections and study tools.

## What runs during an update?

Each Renesas chip has a built-in loader separate from the program you
update. The rear PGM switch gives the PC direct access to MAIN’s loader.
For `Panel CPU`, a circuit samples BAND and FAST at reset. In principle,
that can select the loader without a working PANEL program. **MAIN firmware**
still has to [relay the traffic](main-architecture.md#panel-update-bridge).
MAIN’s loader alone can’t do that. DSP uses a separate update path.

See [what to do if programming fails](https://ft891.n1rwj.com/recovery.html#if-programming-fails)
and [what the recovery evidence shows](recovery.md#evidence-for-the-update-paths).
