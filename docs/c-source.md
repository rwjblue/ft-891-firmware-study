# From C source to an FT-891 image

Yes, code from **[this checkout's C renderer](../c/voltmeter_display.c)** goes into a privately reproducible FT-891 PANEL update. It implements the existing 891flash voltmeter, not a new on-radio feature. The separate [CW width model](../c/cw_width.c) runs in H8 simulation; it is **not** in either update file.

### Where the 254 PANEL bytes come from

| Bytes | Source in the study build |
| ---: | --- |
| 206 | Executable display code compiled from `c/voltmeter_display.c`: screen selection, BCD formatting, drawing and clearing cells. |
| 36 | The upstream font. Only the read-only data section is taken from the separately compiled [reference renderer](https://github.com/fventuri/891flash/blob/80c6c2838abe86ac4e0b9ad85d46b2265f705943/patch-src/voltmeter/panel_volt.c); none of its executable code is linked into the study build. |
| 12 | Upstream assembly entry that calls the renderer and rejoins the existing LCD flush. |

The 42-byte MAIN addition is still upstream assembly. Most of **both** files is stock Yaesu firmware. No DSP image is built. Bytes alone can't tell you which equivalent C source produced them: the build receipt records the study source hash, and the reproducer traces its object into the final link.

| What ran | What was established | What wasn't |
| --- | --- | --- |
| Reference and study voltmeter builds | Both links reproduce the same published MAIN and PANEL regions. The newly linked **study** bytes are used in the package. On private stock inputs, both decoded images and both finished SFL files matched the expected SHA-256s. | No physical updater acceptance, display reading, voltage accuracy or recovery test. Most of the image is still Yaesu's firmware. |
| [Original CW C](../c/cw_width.c) compiled for H8SX | 20,480 comparisons with the isolated stock MAIN selector in GNU sim, including the returned code, resulting status, unchanged width fields and flags. All 17 C width-to-Hz entries also matched the two stock lookups. | This is behavioral equivalence on specified inputs, not byte identity or the original call ABI. No claim about instruction timing, CPU flags on return, DSP or hardware. |
| Original C request decision | 16,384 H8 comparisons against the stock decision after selection: every five-bit selected code, every last-queued byte, and both force states. The request/no-request result and resulting cache byte matched. This agrees with the [recorded MAIN-only observations](cw-width.md). | The comparison stops **before** queue transport. It doesn't prove the DSP accepted or applied a width. |
| Both linked PANEL implementations, at the release address in H8 simulation | The harness verifies the **actual 254 bytes in the test ELF** before calling the assembly entry. Both draws (13.8 V → 9.7 V) check all five cells, including the decimal, unit and cleared tens. All 255 inactive tags preserve the buffer. Watchdog and flush-continuation stubs observe one visit each, in order. | Those two stubs are not the stock services. No PANEL boot, hardware watchdog, LCD transfer or MAIN voltage sampling is simulated. |
| Study renderer on the host | All 65,536 input byte pairs are checked against expected digit placement in a 960-byte buffer with a synthetic font. | This exhaustive byte-pair test runs on the host, not the H8. |

A detail a return-value-only translation misses: when WDH and NAR are both on, the selector sets bit 7 of a separate status byte. Other paths leave it alone. Starting with `0x25`, narrow selection followed by WDH-off ends at `0xa5`, not `0x25`. Its meaning outside this routine isn't established.

## Toolchain: use the 891flash mise setup

Use an 891flash checkout containing [rwjblue's contributor setup, PR #1](https://github.com/fventuri/891flash/pull/1) (`8d50d5c6` was tested). It supplies the H8 assembler, linker and objcopy, plus the Go toolchain for the upstream file packager. Source for the **feature** is read from a separate pinned upstream revision, not the working tree.

```sh
TOOLS=/path/to/891flash
(cd "$TOOLS" && mise trust && mise -E h8 install)
```

For the **C front end**, use `h8300-linux-gnu-gcc` on PATH, or build our [optional Fedora compiler image](../tools/h8cc.Containerfile) using Docker. This recipe sends only the Containerfile as build context:

```sh
docker build -t ft891-h8-cc:16.2.1 - < tools/h8cc.Containerfile
```

Fedora 44's GCC 16.2.1 emits H8 assembly; the PR's **native Binutils 2.47** assemble and link it. Compiler containers run offline with no host mount and no radio or vendor inputs. Omit `--gcc-image` below if using an installed H8 GCC. H8 is not on [Rust's supported target list](https://doc.rust-lang.org/rustc/platform-support.html); a Rust host build isn't an alternative target build.

## Build a patch from a spec

Put `patch.toml` beside your original sources. The stock [release profile](../data/stock-2022-12.toml) supplies the decoded filename, size and digest for each `target.main` or `target.panel`. A spec can include either or both. This is a layout example, not a radio patch:

```toml
name = "FT-891 example"
version = "0.1"
note = "What the change does."

[target.main]
release = "01-10"

[[target.main.place]]
address = 0x80
sources = ["entry.s", "feature.c"]
headers = ["feature.h"]
over = "erased"
# size = 86  # Require an exact size, including any alignment padding.

[[target.main.hook]]
address = 0x20
insn = "jsr"
symbol = "_feature"

[[target.main.bytes]]
address = 0x180
hex = "d0c0"

[target.main.symbols]
_stock_routine = 0x120
```

- `address` is a decoded image offset. A `place` or `hook` starts on an even address; literal `bytes` can start at any offset. Writes must fit the image and not overlap.
- `sources` lists `.s` and `.c` files relative to the spec directory, without symlinks. `headers` is optional; list the local `.h` files the C sources need, including headers included by other headers. Only the declared source and headers are passed to the optional compiler container.
- The builder links all places and hooks for a board together. Each place carries its text followed by read-only data, with linker alignment. No code initializes RAM, so `.data`, `.bss` and common symbols are rejected. Stock symbols are explicit 24-bit addresses. A `jsr` or `jmp` hook occupies four bytes and names an exported symbol at an even address in a place. Match the exact linker spelling: GCC builds can differ on the leading underscore. The [C fixture](../tests/h8/patch/fixture.c) uses an explicit assembly label.
- `over = "erased"` is the default. Use `"stock"` for a deliberate in-place replacement. The erased-byte check only runs when a decoded image is provided.

Use the [891flash binutils and H8 GCC setup above](#toolchain-use-the-891flash-mise-setup); assembly needs only binutils, and literal edits need neither tool. Omit `--gcc-image` when using H8 GCC on PATH.

```sh
mise run build-patch patches/example/patch.toml --out example.patch.json \
  --gcc-image ft891-h8-cc:16.2.1
```

By default, the [891flash JSON](https://github.com/fventuri/891flash/blob/80c6c2838abe86ac4e0b9ad85d46b2265f705943/docs/CREATING_A_PATCH.md) contains replacement bytes and stock fingerprints only. For a private verification build, add `--image "$MAIN"` and choose a new output file in an existing directory **outside any Git or jj checkout**. Repeat `--image` once per target in any order. Each decoded image must match a target by size and SHA-256, not by filename. The builder checks erased placements and adds `expect` (the overwritten bytes) and `result_sha256` (the digest after those writes). That JSON contains stock bytes; do not share or commit it. The builder never updates an image file or opens a device. Applying, stacking, packing and flashing stay with 891flash.

`mise run check` covers spec validation and both JSON modes with fictional data, no H8 tools. With the optional tools installed:

```sh
mise run test-patch --gcc-image ft891-h8-cc:16.2.1
mise run test-patch --upstream "$TOOLS"
```

The first command links C and assembly, checks both hook opcodes and destinations against the link map, then checks the placements and full synthetic apply against `objcopy`. The second is assembly-only: it matches the 86-byte MAIN placement at `0x2f540` and both hooks at `0x3202` and `0x323c` to the [published IF-shift patch](https://github.com/fventuri/891flash/blob/80c6c2838abe86ac4e0b9ad85d46b2265f705943/patches/ft891_ifshift_preserve.patch.json). The checkout must contain that revision; the [source manifest](../data/ifshift-source.sha256) pins both input files. Neither test runs the patch on a CPU or uses Yaesu firmware.

## Compile the display code first

This is the shortest path from the C file to a verified link. It checks both voltmeter implementations and prints their sizes and fingerprints without any Yaesu input, Go packager, simulator or radio:

```sh
mise run reproduce-voltmeter "$TOOLS" --source-only --gcc-image ft891-h8-cc:16.2.1
```

As a negative control, changing only the unit glyph in a temporary copy of the study C still produced a 254-byte PANEL region. The reference passed and the study link failed its byte comparison; no output layout or update was produced. Size alone is not the criterion.

## Run the C against stock behavior

Install mise's optional simulator and run within this checkout. The default host `mise run check` needs only a host C compiler and no vendor files.

```sh
mise -E sim install
mise -E sim run test-h8 --gcc-image ft891-h8-cc:16.2.1 \
  --main "$MAIN" --voltmeter-source "$TOOLS"
```

`MAIN` is the [stock decoded MAIN input](sources.md). Omit it to run the CW self-test and voltmeter fixtures without any Yaesu input. Omit `--voltmeter-source` to skip both renderers. No simulated test ELF is a radio image. The 62-byte stock selector and the 30-byte cache decision used by the optional comparison stay local, in a temporary test executable; only the original test code is in Git.

**Why a simulator gate?** A pristine GNU GDB 17.2 build passed the exit and behavioral tests but failed an independent single-register stack-pop test (exit 34). The pinned `17.2-cw1` build applies a [small simulator-only correction](../mise/sim-single-register.patch) to choose the two-operand MOV entry for stack aliases. It is not an upstream GDB fix or a radio modification. The harness checks a deliberate exit 37, an absolute bit test with distinct address sentinels, and a stack save/restore before accepting results. Use `--sim` to test a different GNU H8 simulator; a failing gate is a failure, not a skip. The GNU source patch is GPL-3.0-or-later, like [the upstream GDB code](https://gnu.googlesource.com/binutils-gdb/+/gdb-17.2-release/sim/h8300/compile.c).

## Reproduce the fixed voltmeter image pair, locally

With a copy you are permitted to use (see [Yaesu's terms](sources.md)), choose a **new private directory outside Git**. Keep the original factory ZIP separately. This command prepares files, never connects to hardware, and does not run Yaesu's updater.

```sh
mise run reproduce-voltmeter "$TOOLS" /path/to/FT-891_Firmware_Update_2022_12.zip \
  /private/path/to/new-voltmeter-directory --gcc-image ft891-h8-cc:16.2.1
```

Only this one published feature is supported. The reproducer authenticates every upstream source input against the [source manifest](../data/voltmeter-source.sha256). It requires successful compiles and links from **both** C sources. Each must equal the release, and the two links must agree with each other. The packager consumes the **study** link in the published layout. Changing a displayed glyph is a different firmware variant: this reproducer refuses to package it. The receipt records the source and region fingerprints. A separate invocation of the **same** packager decodes each output; independently pinned full-image and wrapper fingerprints are checked before the pair is placed in the output directory. No DSP file is generated. No vendor data belongs in a release, PR or CI artifact.

| Candidate | Decoded image SHA-256 | Delivered SFL SHA-256 |
| --- | --- | --- |
| AH065_M_V0110.SFL | `6a47ab4f3e428a2e0f745cb974fb25b6efe13be280efa9377b74fd00e5542fae` | `0bcc75f6ac5ab75f72107e5332c3c4a28f39d7382302fcc2580449fe982a651c` |
| AH065_P_V0101.SFL | `dbff9e00b344f798cd8950f54e3a8d809ae337df4a625a6f96fecdc59f93ef08` | `83aea0f3c43df387469b975b55c098bb020b63985958685aadbc154b146d6a3f` |

**What remains:** The code in this checkout cannot boot MAIN, PANEL or DSP from source. CPU reset and initialization, scheduling, front-panel messaging and the DSP program are not reimplemented here. For CW, the next unanswered operator question is whether the physical passband changes even though MAIN retained the setting; see the [receive-only bench card](cw-width.md#receive-only-bench-card--still-open). A physical baseline does not require installing either candidate.
