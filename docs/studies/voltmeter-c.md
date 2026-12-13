# Voltmeter display — freestanding C reproduction

**Plain-English summary:** The `891flash` community maintains a popular **voltmeter mod** for the FT-891 that shows your supply voltage (for example `13.8V`) on the operating screen. This case study proves that an original freestanding C renderer in this repo ([`c/voltmeter_display.c`](../../c/voltmeter_display.c)) compiles with H8SX GCC to the exact **206 display-code bytes** of a byte-identical local reproduction of that community PANEL update — verified in both host tests and H8SX CPU simulation, without distributing Yaesu firmware or flashing a radio.

*Want to install the voltmeter mod on your own FT-891?* Use [fventuri/891flash](https://github.com/fventuri/891flash) directly. This study implements the existing feature to prove end-to-end C compilation and verification, not a new radio feature.

## Where the 254 PANEL bytes come from

| Bytes | Source in the study build |
| ---: | --- |
| 206 | Executable display code compiled from [`c/voltmeter_display.c`](../../c/voltmeter_display.c): screen selection, BCD (binary-coded decimal) formatting, drawing, and clearing cells. |
| 36 | Upstream 36-byte font table. Only the read-only data section is taken from the separately compiled [reference renderer](https://github.com/fventuri/891flash/blob/80c6c2838abe86ac4e0b9ad85d46b2265f705943/patch-src/voltmeter/panel_volt.c); none of its executable code is linked into the study build. |
| 12 | Upstream assembly trampoline that calls the renderer and rejoins the stock LCD flush. |

The 42-byte MAIN addition (`RM8` CAT meter-read / operating-message voltage hook) remains upstream assembly. Most of both update files is unchanged stock Yaesu firmware, and no DSP file is built. Because bytes alone cannot prove which C source produced them, the local receipt records the study source SHA-256 and traces its object directly into the final link.

## Evidence summary

The [community mod on a paired radio](../bench-2026-12-12.md) showed a
voltage consistent with the supply meter. This was a visual comparison,
not a calibration or a hardware test of the separate study package below.

| What ran | What was established | What was **not** established |
| --- | --- | --- |
| Reference and study voltmeter builds (`stock-binary` / link check) | Both links produce the same published MAIN and PANEL regions; the study's freshly linked bytes go into the package. On private stock inputs, both decoded images and finished `.SFL` wrappers matched the expected SHA-256s below. | No physical updater acceptance, on-radio display reading, voltage accuracy, or recovery test. Most of both images is still Yaesu stock firmware. |
| Both linked PANEL implementations at the release address in H8 sim (`cpu`) | The harness verifies all **254 actual bytes in the test ELF** before calling the assembly entry. Draws (`13.8 V → 9.7 V`) check all five cells including decimal, unit, and cleared tens; all 255 non-operating screen tags preserve the framebuffer; watchdog and flush-continuation stubs record one visit each in order. | Stubs are not stock PANEL services. No PANEL boot, hardware watchdog, LCD bus transfer, or MAIN voltage ADC sampling is simulated. |
| Study renderer on the host (`mise run check`) | All 65,536 two-byte input pairs are checked against expected digit placement in a 960-byte framebuffer with a synthetic font. | Runs on the host CPU, not the H8SX. |

## Reproduce step by step

Requires the [H8 binutils and GCC setup](../h8-toolchain.md#full-h8-binutils-and-c-compiler-setup).

### 1. Verify the C link without any Yaesu firmware

```sh
TOOLS=/path/to/891flash
mise run reproduce-voltmeter "$TOOLS" --source-only --gcc-image ft891-h8-cc:16.2.1
```

This checks both the reference and study builds and prints their sizes and fingerprints with no Yaesu ZIP, Go packager, simulator, or radio.

*Negative control:* Changing only the unit glyph in a temporary copy of `c/voltmeter_display.c` still produced a 254-byte PANEL region, and the reproducer rejected the study link on byte comparison without producing any output. Size alone is not the pass criterion.

### 2. Run the H8SX CPU simulator check

```sh
mise run test-h8 --gcc-image ft891-h8-cc:16.2.1 --voltmeter-source "$TOOLS"
```

See [Built-in MIT H8SX simulator and differential tests](../h8-toolchain.md#built-in-mit-h8sx-simulator-and-differential-tests) for simulator setup and the mandatory gate check.

### 3. Reproduce the local update pair (private, never flashed)

With your authorized copy of the [December 2022 Factory ZIP](../sources.md) and a **new private directory outside this repository (Git/jj)**:

```sh
mise run reproduce-voltmeter "$TOOLS" /path/to/FT-891_Firmware_Update_2022_12.zip \
  /private/path/to/new-voltmeter-directory --gcc-image ft891-h8-cc:16.2.1
```

The reproducer verifies every upstream source against [`data/voltmeter-source.sha256`](../../data/voltmeter-source.sha256), requires both C builds to succeed and match byte-for-byte, packages the **study** object, re-decodes both finished `.SFL` files, and verifies all four SHA-256 digests below before writing the private output directory.

| Candidate | Decoded image SHA-256 | Delivered SFL SHA-256 |
| --- | --- | --- |
| `AH065_M_V0110.SFL` | `6a47ab4f3e428a2e0f745cb974fb25b6efe13be280efa9377b74fd00e5542fae` | `0bcc75f6ac5ab75f72107e5332c3c4a28f39d7382302fcc2580449fe982a651c` |
| `AH065_P_V0101.SFL` | `dbff9e00b344f798cd8950f54e3a8d809ae337df4a625a6f96fecdc59f93ef08` | `83aea0f3c43df387469b975b55c098bb020b63985958685aadbc154b146d6a3f` |

## What remains

This repo cannot boot MAIN, PANEL, or DSP from source — reset/init, scheduling, front-panel messaging, and the DSP program are not reimplemented here. For an original, non-upstream PANEL C reconstruction that fits inside stock flash space without expanding allocations, see [PANEL 01-01 startup display](panel-splash.md).
