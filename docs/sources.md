# Inputs, provenance, evidence and glossary

This study never redistributes Yaesu firmware, manuals, graphics, disassembly, or Ghidra databases. Every finding is tied to public reference documents, SHA-256 digests in [`data/stock-2022-12.toml`](../data/stock-2022-12.toml), and explicit evidence levels.

## External references

| Source | Used for |
| --- | --- |
| [FT-891 Firmware Update Information, 2022-12-26](https://www.yaesu.com/FileLibraryF/BB2B47AE-1018-01AF-FAE48FDCB1919193/FT-891%20Update%20Firmware%20Information%2012-26-22.pdf) | Yaesu's version numbers and release dates. MAIN (`01-10`) and DSP (`02-05`) are dated 2022-12-26; Panel (`01-01`) is dated 2017-09-06 and was carried in the later bundle. |
| [FT-891 product/download page](https://www.yaesu.com/product-detail.aspx?CatName=HF+Transceivers%2FAmplifiers&Model=FT-891) · [December 2022 ZIP at Yaesu](https://www.yaesu.com/Files/BB2B47AE-1018-01AF-FAE48FDCB1919193/FT-891_Firmware_Update_2022_12.zip) | Source for your own local archive. Offline checks need no firmware. A separate [CI acceptance job](../.github/workflows/check.yml) can use a private copy when authorized; it does not download from Yaesu. |
| [Firmware Update Manual, 2212-C](https://www.yaesu.com/FileLibraryF/BB2B47AE-1018-01AF-FAE48FDCB1919193/FT-891_Firmware_Ver_Up_Manual_ENG_2212-C.pdf) | The update information calls this the *Firmware Upgrade Manual*. See p. 1 for terms, p. 2 for menus and filename patterns, and pp. 5, 8 and 10–11 for updater buttons. Yaesu's notes prohibit modification, reverse engineering, decompiling and redistribution of its software. Consult the terms applicable to your copy. This project's MIT license grants no rights to Yaesu material. |
| [English Operating Manual, EH065H201 1611A-BO-2](https://www.yaesu.com/FileLibraryF/4CB893D7-1018-01AF-FA97E9E9AD48B50C/FT-891_OM_ENG_EH065H201_1611A-BO-2.pdf) · [Advance Manual, 1806-F](https://www.yaesu.com/Files/4CB893D7-1018-01AF-FA97E9E9AD48B50C/FT-891_Advance_Manual_ENG_1806-F.pdf) · [CAT Operation Reference Book, 1909-C](https://www.yaesu.com/Files/4CB893D7-1018-01AF-FA97E9E9AD48B50C/FT-891_CAT_OM_ENG_1909-C.pdf) | Operator controls, labels, CAT command definitions and printed page numbers. We reference the manuals rather than hosting them. |
| Yaesu FT-891 Technical Supplement, EH065H90D (2017), [FM path and Q1109](main-rf-tx.md#fm-deviation-on-port-a) (PDF pp. 7, 28, 31, 34, 37, 54), MAIN-23, DSP-1, DSP-3, DSP-5 and PANEL-4 | [Processor part numbers](hardware.md#which-chip-runs-each-program). Earlier 2017 DSP Unit diagrams for lots 1–10 and 11 onward (`DSP 02-05` hardware): Q6007 (TMS320C6746), Q6004 (SPI1 ADC), Q6005 (CS4270), LED0/1 nets. Does not cover late-production `EDSP-UNIT` rev 5 (`TLV320AIC3204`). |
| [Cirrus Logic CS4270, DS686F2](https://statics.cirrus.com/pubs/proDatasheet/CS4270_DS686F2.pdf) | Table 7 and §§6.2, 8: serial clock ratios, SPI write framing and register meanings for 2017-era `CS4270` DSP boards (`DSP 02-05`). |
| [TI TLV320AIC3204 datasheet, SLOS602E](https://www.ti.com/lit/ds/symlink/tlv320aic3204.pdf) · [Application Reference Guide, SLAA557](https://www.ti.com/lit/ml/slaa557/slaa557.pdf) | Late-production `EDSP-UNIT` rev 5 (`DSP 02-06`–`02-08+`) audio codec: 32-pin `RHB` pinout, `SPI_SELECT` / `LDO_SELECT` straps, SPI Mode 1 (`CPOL=0, CPHA=1`) and I²C (`0x18`) control framing, zero-PLL clock/RC constraints, 24-bit left-justified master timing, and Page 0 / Page 1 power and routing registers. |
| [Macronix MX29GL640E T/B product specification](https://www.macronix.com/en-us/products/NOR-Flash/Parallel-NOR-Flash/Pages/spec.aspx?p=MX29GL640E%20T/B) · [Macronix AN0220V1 (`S29GL_N` vs. `MX29GL_E`)](https://www.mxic.com.tw/Lists/ApplicationNote/Attachments/1974/AN0220V1%20-%20Comparing%20Spansion%20S29GL_N%20with%20Macronix%20MX29GL_E.pdf) | Late-production `EDSP-UNIT` rev 5 parallel NOR flash (`MX29GL640EBXEI-70G`): 64 Mbit (8 MiB) Bottom Boot (`EB`) sector architecture (8×8 KiB + 127×64 KiB), `48-LFBGA` cross-reference, 16-word write-buffer programming (`0x25`/`0x29`), and sector erase (`0x80`/`0x30`) compatibility. |
| [TI ADC101S021 datasheet, SNAS307G](https://www.ti.com/lit/ds/symlink/adc101s021.pdf) | Figure 3: SPI1 converter output timing and position of the ten sample bits. |
| [TI TMS320C6746 datasheet, SPRS591F](https://www.ti.com/lit/ds/symlink/tms320c6746.pdf) · [Technical reference manual, SPRUH80C](https://www.ti.com/lit/ug/spruh80c/spruh80c.pdf) | DSP memory map, interrupt assignments and peripheral registers. See especially datasheet pp. 19–21, Tables 6-6 and 6-60, and reference manual §26.3.19. |
| [Renesas H8SX/1653 Group Hardware Manual, Rev. 1.00](https://www.renesas.com/en/document/mah/h8sx1653-group-hardware-manual) | Memory map, vector table layout, 370 peripheral I/O register definitions shared by MAIN and PANEL, and [MAIN Port D pin assignments](main-rf-tx.md#am-and-fm-selection-on-port-d) (Table 1.1, §9.2.7). |
| [fventuri/ft891-internals](https://github.com/fventuri/ft891-internals/tree/156933cc63c55f244a45c2d22953d5cfb19d82d6) · [fventuri/891flash](https://github.com/fventuri/891flash/tree/80c6c2838abe86ac4e0b9ad85d46b2265f705943) | Prior MAIN/PANEL/DSP research, `.SFL` decoding, and community patching/flashing tools. These research references are historical. The [Web Flasher](../sim/README.md) separately fetches [digest-checked JavaScript](../data/891flash-web.toml) at build time. |

## Decoding local MAIN, PANEL, and DSP images

Yaesu's December 2022 ZIP contains three firmware members:

- `AH065_M_V0110.SFL` — encoded MAIN update wrapper
- `AH065_P_V0101.SFL` — encoded PANEL update wrapper
- `AH065_V0205.dat` — unencrypted TI C674x boot table for DSP (decoded into a 256 KiB L2 RAM image via `mise run study dsp --decode`)

An `.SFL` file is Yaesu's encoded update wrapper, not raw flash bytes. Commands that inspect MAIN or PANEL code expect a **decoded 393,216-byte raw flash image (`.bin`)**, stored **outside** this repository.

To check your local ZIP first (without extracting it), run [`mise run setup`](../CONTRIBUTING.md#setup) once for the Node tools, then run offline:

```sh
mise run study inventory ~/Downloads/FT-891_Firmware_Update_2022_12.zip
```

`inventory` checks the outer ZIP SHA-256 and each of the three firmware members independently. It matches case-sensitive POSIX basenames, reports missing or duplicate entries and size/hash mismatches, and checks the CRC of each member it reads. A repacked archive can have all three members match even if the outer ZIP differs. A mismatch prints the complete report and exits with status 1; a malformed ZIP prints only a diagnostic. Measured hashes live in [`data/stock-2022-12.toml`](../data/stock-2022-12.toml); they are local fingerprints, **not** a vendor signature.

The Node command reads regular, single-disk ZIP32 files with a standard central directory ending at the ZIP end record (and optional ZIP comment). It reads only uniquely matched, size-matched member payloads, which must be unencrypted and stored or deflated. ZIP64, split archives, and trailing bytes after the end record/comment are not supported. The Python `ft891study.stock` API is unchanged.

To decode the MAIN and PANEL `.SFL` wrappers offline into a private directory outside this repository (Git/jj), for example `$HOME/ft891-private`:

```sh
umask 077
mkdir -p "$HOME/ft891-private"
# Extract the two wrappers and the DSP boot table into your private directory
unzip -j ~/Downloads/FT-891_Firmware_Update_2022_12.zip \
  '*AH065_M_V0110.SFL' '*AH065_P_V0101.SFL' '*AH065_V0205.dat' \
  -d "$HOME/ft891-private"

# Choose ONE method. Option A: 891flash’s offline ft891patch (on PATH)
ft891patch decode -in "$HOME/ft891-private/AH065_M_V0110.SFL" -out "$HOME/ft891-private/AH065_M_V0110.bin"
ft891patch decode -in "$HOME/ft891-private/AH065_P_V0101.SFL" -out "$HOME/ft891-private/AH065_P_V0101.bin"

# Option B instead: ft891-internals' reference script
# python3 /path/to/ft891-internals/decode_sfl.py "$HOME/ft891-private/AH065_M_V0110.SFL" "$HOME/ft891-private/AH065_M_V0110.bin"
# python3 /path/to/ft891-internals/decode_sfl.py "$HOME/ft891-private/AH065_P_V0101.SFL" "$HOME/ft891-private/AH065_P_V0101.bin"

MAIN="$HOME/ft891-private/AH065_M_V0110.bin"
PANEL="$HOME/ft891-private/AH065_P_V0101.bin"
DSP="$HOME/ft891-private/AH065_V0205.bin"
# Optional: reconstruct DSP memory for analysis, not for an update.
mise run study dsp "$HOME/ft891-private/AH065_V0205.dat" --decode "$DSP"
```

MAIN and PANEL have the same length. Use the decoded SHA-256 values in [the profile](../data/stock-2022-12.toml) to distinguish them, not the filename or length. For DSP updates the original input is the `.dat`, never the flat analysis image.

### Which commands accept which inputs

`mise run study --help` lists the offline Node commands. Help and `fram-verify`
need no npm setup; run `mise run setup` once before using the other actions.
The task does not invoke Python, even on errors.

| Command | Input required | Notes |
| --- | --- | --- |
| `mise run check`, `test`, `test-c`, `test-ghidra`, `test-patch`, `test-panel-splash`, `study map`, `study progress` | **None** | Fully offline using checked-in tables and synthetic fixtures. |
| `mise run study inventory <zip>` | Factory ZIP | Read-only hash and member verification. |
| `mise run study menus`, `functions`, `cat` | Decoded `MAIN` `.bin` | Offline Node after `setup`; verifies exact size and decoded SHA-256 before reading table records. |
| `mise run study cw-width` | Decoded `MAIN` `.bin` | Offline Node after `setup`; verifies exact size and decoded SHA-256 before comparing both width tables. Only `--assembly` needs the optional H8 disassembler. |
| `mise run study dsp <dat>` | Stock `DSP` `.dat`; decoded `MAIN` `.bin` for `--check-models` | Offline Node after `setup`. The default reports boot-table metadata; `--decode <bin>` writes a new private 256 KiB L2 image outside Git/jj. `--audit-cinit` also verifies the decoded DSP fingerprint and initialized RAM extents. `--check-models <main>` prints that audit before verifying MAIN and comparing widths and gains. Choose at most one flag. |
| `mise run ghidra-project`, `decomp-export` | Decoded `MAIN`, `PANEL`, or `DSP` `.bin` | Outputs stay strictly outside the study repo. |
| `mise run build-patch` | None (default) or `--image` decoded `.bin` | Both `--image` and `--stackable` add `expect` bytes; keep them outside all Git/jj checkouts. |
| `mise run test-h8` | None (self-tests) or optional `--main` decoded `.bin` | Stock CW differential checks require `--main`. |
| `mise run reproduce-voltmeter`, `mise run panel-splash` | None (source-only / public tests) or Factory ZIP | Full local reproduction accepts the Factory ZIP directly. |

*Toolchain note:* `build-patch` (for C/asm), `test-patch`, `reproduce-voltmeter`, `test-h8`, and `panel-splash` require optional H8 cross-compilation and/or CPU simulation tools in addition to `mise install` (see [H8SX toolchain & CPU simulation](h8-toolchain.md)).

## Evidence levels

Every claim in the docs and every row in [`data/map/`](../data/map/) uses one of five canonical evidence tags. Never promote a finding to a stronger tag without new evidence.

| Tag | Meaning | Examples & boundaries |
| --- | --- | --- |
| `upstream` | Claim reported by another project (`891flash`, `ft891-internals`) that has **not** been independently verified in this repo — even if upstream tested it on a radio. | Hook addresses and RAM flags imported from `891flash` patch notes; upstream patch-cave allocations in erased stock flash. |
| `manual` | Documented directly by the manufacturer (Yaesu, Renesas or TI documentation). | Menu page numbers, version display menus (`18-01`–`18-03`), the 370 H8SX/1653 I/O register addresses and widths. |
| `stock-binary` | Checked directly against the verified decoded stock image (either via an automated reader/test in `ft891study/` or static disassembly/Ghidra analysis of the exact pinned image). | Menu/function label tables, CW width tables, vector target addresses, inline dispatcher entry points, and Ghidra-analyzed function/RAM identifications. *Static reading of a function establishes its address and control flow, not runtime behavior on a radio.* |
| `cpu` | Observed by executing code in the MIT C99 H8SX or [C674x simulator](../sim/README.md) or a bounded [C674x packet schedule](dsp.md#executing-the-command-table-initializer), with explicit initial state and limits. | `cw_request_decision` comparisons, `PANEL` startup display and callsign execution from finished `.SFL` decodes, and C674x DSP runtime/math checks. Does **not** prove physical LCD timing, DSP filtering, or RF behavior. |
| `bench` | Measured directly on a physical FT-891 with recorded firmware versions, settings, and controls. | Currently **0 map rows** across all boards. [Patched radio observations](bench-2026-12-12.md) do not identify stock symbols. |

## Glossary

- **Base table / Topic tables:** Each board's firmware map merges a base file (`data/map/<BOARD>-<VERSION>.tsv`) with modular topic files (`data/map/<BOARD>-<VERSION>/*.tsv`, such as `registers.tsv`, `vectors.tsv`, and subsystem files).
- **Candidate SFL:** A locally built, un-flashed `.SFL` update file verified offline in simulation and kept privately outside Git.
- **CPU simulation:** Run H8SX or TMS320C674x machine code with explicit inputs and modeled peripherals. The built-in [H8SX](h8-toolchain.md#built-in-mit-h8sx-simulator-and-differential-tests) and [C674x](../sim/README.md) runners use the same freestanding C99 CPU cores as [RadioSim](../sim/README.md).
- **Decoded image:** A raw 393,216-byte flash image (`.bin`) decoded from a MAIN or PANEL `.SFL` wrapper, or a flat 262,144-byte C674x L2 RAM image decoded from DSP's `AH065_V0205.dat`.
- **`expect` bytes:** The original stock firmware bytes recorded alongside a patch write in image-backed `891flash` JSON so `ft891patch` can verify it is patching the exact expected stock bytes before overwriting them. Because `expect` fields contain stock Yaesu bytes, image-backed JSON stays private.
- **Factory ZIP:** Yaesu's official `FT-891_Firmware_Update_2022_12.zip` archive.
- **Ghidra:** Open-source reverse-engineering suite (disassembler and decompiler) pinned by `mise.toml` to analyze MAIN, PANEL, and DSP firmware privately.
- **H8SX:** MAIN and PANEL each have a [Renesas H8SX/1653R](hardware.md#which-chip-runs-each-program) with 384 KiB of internal flash. Both firmware images are big-endian.
- **891flash JSON:** Declarative patch format consumed by `891flash`'s `ft891patch` tool. Default builds omit `expect`. Image-backed and stackable builds are private; see [patch output modes](patch-specs.md#running-build-patch-public-vs-private-json).
- **[PANEL](hardware.md):** The front-panel board. Its processor draws the LCD and runs the firmware identified by `18-03 LCD VERSION` (`PANEL 01-01` in the December 2022 bundle).
- **Private decomp export:** Deterministic Ghidra C files and TSV navigation indexes emitted by `mise run decomp-export` into a separate private directory or private companion repository.
- **Radio terms (`VFO`, `CAT`, `IF`, `CW`, `SSB`):** **VFO** = Variable-Frequency Oscillator (a tuning register, e.g., VFO-A / VFO-B); **CAT** = Computer-Aided Transceiver (serial remote-control protocol); **IF** = Intermediate Frequency (internal receiver signal path where filtering happens); **CW** = Continuous Wave (Morse code); **SSB** = Single Sideband (voice modes LSB/USB).
- **Receipt:** A local JSON or TOML verification summary (`MANIFEST.toml`, `receipt.json`) pinning input/output SHA-256 digests, tool versions, and study commit hashes for reproducibility.
- **SFL wrapper:** Yaesu's encoded update container format (`.SFL`) distributed inside the Factory ZIP.
