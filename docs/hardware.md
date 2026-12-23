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

Page codes are from Yaesu's *FT-891 Technical Supplement*, EH065H90D (2017). For MAIN `01-10`'s `manual`-verified MCU GPIO outputs, 24-bit RF shift register (`Q1082`), and Audio/RF/MCU DAC channels (`Q1109`/`Q1076`/`Q1022`), see [`data/hardware/`](../data/hardware/main-q1022-outputs.tsv) and the [MAIN RF/hardware-control notes](main-rf-tx.md#main-01-10-hardware-output-inventory-and-verified-stock-quirks).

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

### Memory by board (RAM, flash and FRAM)

Each board has its own memory. Don't add the rows into one radio-wide RAM
total: MAIN and PANEL don't share RAM, and the DSP splits its on-chip SRAM
across cache and unified L2 levels. **All figures below are hardware or
addressed capacities, not free space for patches** — stock code, runtime
buffers, stack, settings, memories and factory alignment already occupy
most of each area.

| Board | Memory | Capacity | Address range | Survives power-off? | Used for |
| --- | --- | --- | --- | --- | --- |
| MAIN (`Q1022`) | On-chip flash ROM | 384 KiB | `0x000000`–`0x05ffff` | Yes | MAIN firmware (`01-10`). |
| MAIN (`Q1022`) | On-chip SRAM | 40 KiB | `0xff2000`–`0xffbfff` | No | MAIN working state, VFO buffers, serial queues and stack. |
| MAIN (`Q1041`) | SPI FRAM (Port F) | 32 KiB (256 Kbit, `MB85RS256APNF-G-JNERE1`) | `0x0000`–`0x7fff` (SPI) | Yes | Menu settings, VFO/band records, memories and factory alignment (**MAIN only**). |
| PANEL (`Q7004`) | On-chip flash ROM | 384 KiB | `0x000000`–`0x05ffff` | Yes | PANEL firmware (`01-01`), fonts and LCD artwork. |
| PANEL (`Q7004`) | On-chip SRAM | 40 KiB | `0xff2000`–`0xffbfff` | No | Display payloads, 960 B LCD framebuffer, serial ring and stack. |
| DSP (`Q6007`) | On-chip L1P RAM / cache | 32 KiB *(shared pool; reset default 32 KiB cache)* | `0x11e00000`–`0x11e07fff` | No | C674x Level 1 program cache / RAM. |
| DSP (`Q6007`) | On-chip L1D RAM / cache | 32 KiB *(shared pool; reset default 32 KiB cache)* | `0x11f00000`–`0x11f07fff` | No | C674x Level 1 data cache / RAM. |
| DSP (`Q6007`) | On-chip L2 unified RAM / cache | 256 KiB *(shared pool; reset default 256 KiB RAM)* | `0x11800000`–`0x1183ffff` | No | Loaded DSP `02-05` sections (124,180 B), BSS, audio DMA buffers and stack. |
| DSP (`Q6007`) | On-chip L2 boot ROM | 1,024 KiB | `0x11700000`–`0x117fffff` | Yes (fixed ROM) | TI factory boot ROM; cannot hold application code. |
| DSP (`Q6003` / external) | EMIFA CS2 NOR flash | 8 MiB (64 Mbit): 2017 `PZ28F064M29EWBA` (`Q6003`, `DSP-3`); rev 5 `MX29GL640EBXEI-70G` | `0x60000000`–`0x607fffff` (`0x60000000` window) | Yes | DVS voice memory (`0x60180000`–`0x603fffff`) in stock DSP `02-05`; lower flash holds DSP boot storage (exact boot-loader partition layout remains `UNPROVEN`). |

- **MAIN and PANEL (`R5F61653RN50FPV`, `manual` / `stock-binary` / `cpu`):**
  [Renesas REJ09B0413-0200](https://www.renesas.com/en/document/mah/h8sx1658r-group-h8sx1658m-group-hardware-manual#page=41)
  (§1.2 Table 1.3, p. 9 / PDF p. 41; §3.4 Figure 3.3, pp. 84–85 / PDF
  pp. 116–117; §23, p. 1001 / PDF p. 1033) specifies **384 KiB** of on-chip
  flash ROM (`0x000000`–`0x05ffff`) and **40 KiB** of on-chip static RAM
  (`0xff2000`–`0xffbfff`) for `R5F61653RN50FPV`, matching
  [REJ09B0219-0100](https://www.renesas.com/en/document/mah/h8sx1653-group-hardware-manual#page=120)
  (§1.1, p. 1 / PDF p. 51; §3.4.1 Figure 3.1, pp. 69–70 / PDF pp. 119–120).
  MAIN and PANEL each have their own chip and private 40 KiB RAM pool,
  matching the [simulator's 40 KiB per MCU](../sim/README.md#timing-and-hardware-limits)
  and cold-boot RAM clears in
  [MAIN (`0xff2008`–`0xffbfdf`)](main-architecture.md#boot-sequence-and-standby-wake-up)
  and [PANEL (`0xff2002`–`0xffbfdf`)](panel.md#startup-sequence-vector_reset-0x10f6).
- **External SPI FRAM (`Q1041`, `manual` / `stock-binary`):**
  Only **MAIN** talks to the external nonvolatile SPI FRAM over bit-banged
  Port F (`PF0`–`PF4`; see
  [persistent SPI FRAM storage](main-architecture.md#persistent-spi-fram-storage-datamapmain-01-10storagetsv)
  and the [FRAM address catalog](main-vfo-memory.md#32-kib-spi-fram-address-catalog-storagetsv)).
  Neither PANEL nor DSP has its own copy. Yaesu's *FT-891 Technical Supplement*
  (`EH065H90D`, `MAIN-10` PDF p. 37 and `MAIN-23` PDF p. 53) identifies the chip
  as **`Q1041` (`MB85RS256APNF-G-JNERE1`)**, a 256 Kbit (**32 KiB**) Fujitsu
  SPI FRAM wired to `Q1022` `PF0` (`FCS` → pin 1 `/CS`), `PF1` (`FSI` → pin 5
  `SI`), `PF2` (`FWP` → pin 3 `/WP`), `PF3` (`FCL` → pin 6 `SCK`), and `PF4`
  (`FDA` → pin 2 `SO`). That 32 KiB die size matches stock MAIN's addressed
  `0x0000`–`0x7fff` (32,768 bytes) and the 32 KiB two-pass `SPR`
  [full FRAM backup](cat.md#full-fram-backup-over-enhanced-usb-cat)
  (`16,384` even-address reads, checked offline by `mise run study fram-verify`).
- **TI `TMS320C6746EZWT3` on-chip RAM (`manual`):**
  [TI SPRS591F](https://www.ti.com/lit/ds/symlink/tms320c6746.pdf#page=7)
  (Table 3-1, p. 7; §3.3 & §3.3.2.3 / Table 3-2, pp. 8, 12; Table 3-4,
  pp. 19–21) gives **320 KiB** of on-chip DSP core RAM across L1P (32 KiB),
  L1D (32 KiB) and L2 (256 KiB). Each level's cache and addressable SRAM
  share the same physical array — don't count them twice. Per
  [TI SPRUH80C](https://www.ti.com/lit/ug/spruh80c/spruh80c.pdf#page=87)
  (§4.2, p. 87), L1P and L1D each partition into 0, 4, 8, 16 or 32 KiB of
  cache (reset default: 32 KiB cache each), and L2 partitions into 0, 4, 8,
  16, 32, 64, 128 or 256 KiB of cache (reset default: 256 KiB normal RAM).
  The local `0x00xxxxxx` entries in `SPRS591F` Table 3-4 (p. 19) alias the
  same L2/L1P/L1D blocks as `0x11xxxxxx` (p. 21). Unlike sibling C6747
  parts, the C6746 has **no** 128 KiB shared SRAM at `0x80000000`
  (`SPRS591F` Table 3-4, p. 21; see
  [DSP interrupts and MMRs](dsp.md#interrupts-and-peripheral-mmrs-vectorstsv-registerstsv)).
  The silicon also includes small peripheral-local RAMs (two PRU cores with
  4 KiB instruction and 512 B data RAM each, `SPRS591F` p. 2; 8 KiB EMAC
  control RAM, Table 3-4, p. 20) that aren't general DSP working RAM and
  aren't used by stock `DSP 02-05`.
- **Flat 256 KiB DSP analysis image (`stock-binary`):**
  `mise run study dsp --decode` places the eight loadable sections of
  `AH065_V0205.dat` (124,180 bytes) into a flat 256 KiB (`262,144 B`) view
  of L2 RAM (`0x11800000`–`0x1183ffff`), zero-filling the five unloaded
  gaps (137,964 bytes used for runtime BSS, scratch and stack; see
  [DSP boot table and C674x setup](ghidra-decomp.md#dsp-02-05-boot-table-and-c674x-setup)).
  That analysis image covers only L2 RAM — not L1P/L1D or external flash —
  and isn't an update file.
- **DSP chip capabilities vs. radio board (`manual` on 2017 DSP Unit; remaining unknowns flagged):**
  The C6746 silicon supports external memory over **EMIFA** (async
  SRAM/NOR/NAND flash or 16-bit SDRAM) and a **16-bit DDR2/mDDR**
  controller up to 256 MiB (`SPRS591F` Table 3-1, p. 7; §3.3.2.1, p. 12).
  In stock `DSP 02-05` (`stock-binary`), `dsp_main` configures EMIFA async
  registers (`AWCC` `0x68000004`, `CE2CFG` `0x68000010`) and accesses
  external **NOR flash on EMIFA CS2 (`0x60000000`)** for
  [DVS voice memory](dsp.md#tx-audio-chain-cw-keying-and-dvs-emifa-nor-voice-memory-tx-cw-dvstsv).
  Mapped `DSP 02-05` code doesn't configure DDR2/mDDR (`0xb0000000`),
  EMIFA SDRAM (`0x40000000`), or the L1/L2 cache-mode registers
  (`L2CFG`/`L1PCFG`/`L1DCFG` at `0x01840000`–`0x01840040`). On the 2017 DSP
  Unit (`EH065H90D`, `DSP-3` PDF p. 83, `manual`), the EMIFA CS2 parallel NOR
  flash is **`Q6003` (`PZ28F064M29EWBA`, 64 Mbit / 8 MiB)** and **no external
  DDR2 or SDRAM chip is connected** (`DDR_*` balls are left unconnected). On
  late-production **`EDSP-UNIT` rev 5**, top-side macro inspection identifies
  the parallel NOR flash as a 64 Mbit (8 MiB) Bottom Boot Macronix
  `MX29GL640EBXEI-70G` with no external SDRAM or DDR2/mDDR chip visible on the
  top side. Two details remain open: (1) the exact off-chip SBL partition
  layout in NOR flash (and bottom-side population of `EDSP-UNIT` rev 5) hasn't
  been verified here; and (2) while mapped `DSP 02-05` code leaves TI's reset
  cache defaults untouched, the live L1/L2 cache split hasn't been checked on
  hardware (`bench`) or traced through the off-chip boot loader.

### DSP Unit hardware revisions

Macro inspection of a late-production 2026 (Lot 20) FT-891 shipping with
factory `MAIN 01-10` / `DSP 02-08` / `LCD 01-01` shows a revised DSP
daughterboard marked **`EDSP-UNIT`**, **`FET-ML 94V-0 26601`**, boxed **`5`**.
The processor core, master crystal, PMIC, SPI1 ADC and analog op-amps remain
the same family as the 2017 DSP Unit (*FT-891 Technical Supplement*
EH065H90D), while the audio codec and parallel NOR flash changed:

| Subsystem | 2017 DSP Unit (`DSP 02-05`, EH065H90D) | Late-production `EDSP-UNIT` rev 5 (`DSP 02-06`–`02-08+`) | Status |
| --- | --- | --- | --- |
| DSP core | TI `TMS320C6746EZWT3` (`Q6007`) | TI `TMS320C6746EZWT` (`375`) | Unchanged processor family |
| Master clock | `18.432 MHz` crystal | `18.432 MHz` crystal | Unchanged |
| Audio codec | Cirrus Logic `CS4270` (`Q6005`) | TI `TLV320AIC3204` (32-pin VQFN `RHB`) | **Changed** (incompatible control & register map) |
| Parallel NOR flash | Micron `PZ28F064M29EWBA` (`Q6003`, 64 Mbit / 8 MiB, `DSP-3` PDF p. 83) | Macronix `MX29GL640EBXEI-70G` (64 Mbit / 8 MiB Bottom Boot, `48-LFBGA`, 70 ns) | Updated; JEDEC/CFI command-compatible with `DSP 02-05` DVS writes |
| PMIC | TI `TPS650061` | TI `TPS650061` (`DAJ`) | Unchanged |
| SPI1 AGC / S-meter ADC | TI `ADC101S021` (`Q6004`) | TI `ADC101S021` (`X08C`) | Unchanged |
| Analog op-amps | Dual op-amps | 2× NJR `NJM12904` | Unchanged |

Because stock `DSP 02-05` (`AH065_V0205.dat`) initializes only the original
`CS4270` codec, flashing `DSP 02-05` onto an `EDSP-UNIT` rev 5 radio leaves
the `TLV320AIC3204` serial audio clocks disabled and stalls DSP startup.
See [EDSP-UNIT rev 5 hardware revision](dsp.md#edsp-unit-rev-5-hardware-revision-tlv320aic3204-and-mx29gl640ebxei-70g)
for the verified clocking, register-framing and NOR-flash details (along with
remaining hardware-blocked unknowns), and
[Do not downgrade newer factory DSP firmware](recovery.md#do-not-downgrade-newer-factory-dsp-firmware)
for operator safety. MAIN-only builds flash and run normally alongside
untouched factory `DSP 02-08`.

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
