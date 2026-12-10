# H8SX toolchain and CPU simulation

Both MAIN (`01-10`) and PANEL (`01-01`) run on **Renesas H8SX/1653** microcontrollers. This guide covers the optional cross-compilation, disassembly, and CPU simulation tools used to build and verify freestanding H8 C code offline — without a radio or serial port.

## Mise environments at a glance

This study uses **four** distinct `mise` environments across two repositories. Note in particular that `mise -E h8` in *this* repository is **not** the same as `mise -E h8` in `891flash` PR #1:

| Checkout & command | What it installs | Needed for |
| --- | --- | --- |
| **This repo:** `mise install` (default) | Python, Ruff, Ghidra 12.2, Temurin JDK 25, `ft891-h8` & `ghidra-c6000` | `check`, `test`, `test-c`, `test-ghidra`, `study`, `ghidra-project`, `decomp-export` |
| **This repo:** `mise -E h8 install` | `http:ft891-h8-objdump@2.47` (**`h8300-elf-objdump` only**) | `mise -E h8 run study cw-width "$MAIN" --assembly` |
| **This repo:** `mise -E sim install` | Patched GNU GDB H8 simulator (`17.2-cw1`, `h8300-elf-run`) | `mise -E sim run test-h8`, `mise -E sim run panel-splash`, custom H8 ELF simulation |
| **`891flash` PR #1:** `(cd "$TOOLS" && mise -E h8 install)` | `http:h8300-elf@2.47` (full binutils: `as`, `ld`, `objcopy`, `nm`) + `go@1.21.13` | `build-patch`, `test-patch`, `test-h8`, `reproduce-voltmeter`, `panel-splash` |

**Important coupling:** `ft891study/h8cc.py` locates `as`, `ld`, `objcopy`, and `nm` via `mise where http:h8300-elf@2.47` in your shared mise install cache — it does not fall back to a system `PATH` binutils install. Running `(cd "$TOOLS" && mise trust && mise -E h8 install)` once from an `891flash` checkout with [PR #1](https://github.com/fventuri/891flash/pull/1) (`8d50d5c6` tested) populates that shared mise cache for all `build-patch`, `test-patch`, `test-h8`, `reproduce-voltmeter`, and `panel-splash` commands.

## Full H8 binutils and C compiler setup

1. **H8 binutils + Go packager (from `891flash` PR #1):**

   ```sh
   TOOLS=/path/to/891flash
   (cd "$TOOLS" && mise trust && mise -E h8 install)
   ```

   Source for upstream features (voltmeter, IF-shift) is read from a pinned upstream revision, not your working tree.

2. **H8 C compiler (`h8300-linux-gnu-gcc` or Docker container):**

   Use `h8300-linux-gnu-gcc` on `PATH`, or build the [optional Fedora compiler image](../tools/h8cc.Containerfile) with Docker (sends only the Containerfile as build context):

   ```sh
   docker build -t ft891-h8-cc:16.2.1 - < tools/h8cc.Containerfile
   ```

   Fedora 44's GCC 16.2.1 emits H8SX assembly (`.s`); native Binutils 2.47 from step 1 assembles and links it. Compiler containers run offline (`--network none --read-only`) with no host mounts and only explicitly declared `.c`/`.h` sources passed in. Omit `--gcc-image ft891-h8-cc:16.2.1` in commands below if you have `h8300-linux-gnu-gcc` on `PATH`.

   *(H8 is not on [Rust's supported target list](https://doc.rust-lang.org/rustc/platform-support.html); Rust cannot target MAIN or PANEL directly.)*

## Optional host H8 disassembler (`mise -E h8`)

To inspect the two short stock CW selector disassembly ranges on your terminal without installing `891flash` or Docker:

```sh
mise -E h8 install
mise -E h8 run study cw-width "$MAIN" --assembly
```

This requires a native C/C++ build toolchain and `make` (Xcode Command Line Tools on macOS) to build `h8300-elf-objdump` from the pinned source archive. Output goes only to your terminal; nothing opens a serial port or modifies an image.

## GNU H8 simulator and differential tests (`mise -E sim`)

Install the optional H8SX CPU simulator inside this checkout:

```sh
mise -E sim install
mise -E sim run test-h8 --gcc-image ft891-h8-cc:16.2.1 \
  --main "$MAIN" --voltmeter-source "$TOOLS"
```

- Omit `--main "$MAIN"` to run the CW self-test and voltmeter fixtures without any Yaesu image.
- Omit `--voltmeter-source "$TOOLS"` to skip the voltmeter renderer comparison.
- No simulated ELF is a radio update. When `--main` is passed, the 62-byte stock selector and 30-byte cache decision stay in a temporary local test executable; only original test code lives in Git.

### Why a patched simulator (`17.2-cw1`) and gate check?

A pristine GNU GDB 17.2 build passed the exit and behavioral tests but failed an independent single-register stack-pop test (exit 34). The pinned `17.2-cw1` build applies a [small simulator-only correction](../mise/sim-single-register.patch) (GPL-3.0-or-later, matching [upstream GDB](https://gnu.googlesource.com/binutils-gdb/+/gdb-17.2-release/sim/h8300/compile.c)) to pick the two-operand `MOV` entry for stack aliases. It is not an upstream GDB fix or a radio patch.

Before accepting any simulation result, the test harness runs a mandatory simulator gate checking:

1. Deliberate simulator exit code `37`.
2. An absolute bit test with distinct address sentinels.
3. A single-register stack save/restore round trip.

Use `--sim` to test a different `h8300-elf-run` binary; a failing gate aborts the run rather than skipping.

## Testing a custom patch in H8 simulation

Note that `mise -E sim run test-h8` and `mise -E sim run panel-splash` are study-specific harnesses (CW/voltmeter and PANEL startup display), and `mise run test-patch` checks linking and `objcopy` layout without executing instructions on a CPU.

To execute your own freestanding H8SX patch or routine in the GNU simulator:

1. **Use the repo's startup and linker templates:**
   - [`tests/h8/start.s`](../tests/h8/start.s) — minimal H8SX entry point and simulator exit convention: set `r0h` to the exit code, `r0l = 0`, `r1 = 0xdead`, `r2 = 0xbeef`, then execute `sleep`.
   - [`tests/h8/semantics.s`](../tests/h8/semantics.s) — example assembly harness showing register/CCR seeding and exit-code assertions.
   - [`tests/h8/display.x`](../tests/h8/display.x) — example linker script placing sections at fixed H8SX ROM/RAM addresses for simulation.
2. **Assemble and link** with `h8300-elf-as` / `h8300-elf-ld -m h8300sxelf --no-relax` (from `mise where http:h8300-elf@2.47`).
3. **Run in the pinned simulator:**

   ```sh
   mise -E sim exec -- h8300-elf-run --h8300sx /tmp/your-test.elf
   ```

   The simulator also supports `--watch-cycles-int` and `--watch-pc-int` (used by [`ft891study/splashsim.py`](../ft891study/splashsim.py) to bound execution and verify execution reached exact target PCs). Keep any ELF containing slices of Yaesu firmware strictly outside this Git checkout (`.elf` and `.o` are blocked by `tools/check_public_files.py`).

## Next steps

- Ready to compile a patch spec into `891flash` JSON? See [Building patches from specs](patch-specs.md).
- Want to see concrete C-to-image case studies? See [Voltmeter C reproduction](studies/voltmeter-c.md) and [PANEL 01-01 startup display](studies/panel-splash.md).
