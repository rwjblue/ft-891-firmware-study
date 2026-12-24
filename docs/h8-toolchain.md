# H8SX toolchain and CPU simulation

Both MAIN (`01-10`) and PANEL (`01-01`) run on **Renesas H8SX/1653** microcontrollers. This guide covers the optional cross-compilation, disassembly, and CPU simulation tools used to build and verify freestanding H8 C code offline — without a radio or serial port.

## Mise environments at a glance

The tools you get from `mise -E h8` depend on which repo you run it in:

| Checkout & command | What it installs | Needed for |
| --- | --- | --- |
| **This repo:** `mise install` (default) | Python, Ruff, Zig, Ghidra 12.2, Temurin JDK 25, `ft891-h8` & `ghidra-c6000` | `check`, `test`, `test-c`, `build-wasm`, `sim-tui`, `sim-script`, `sim-web`, `test-ghidra`, `study`, `ghidra-project`, `decomp-export` |
| **This repo:** `mise -E h8 install` | `http:ft891-h8-objdump@2.47` (**`h8300-elf-objdump` only**) | `mise -E h8 run study cw-width "$MAIN" --assembly` |
| **`891flash` / `ft-891-patches`:** `(cd "$TOOLS" && mise -E h8 install)` | `http:h8300-elf@2.47` (full binutils: `as`, `ld`, `objcopy`, `nm`) ; Go comes from `891flash` only | `build-patch`, `test-patch`, `test-h8`, `test-patch-sim`, `reproduce-voltmeter`, `panel-splash`, and subsystem differential harnesses |

`tools/h8cc.ts` (and `ft891study/h8cc.py` for remaining Python harnesses) locates `as`, `ld`, `objcopy` and `nm` with
`mise where http:h8300-elf@2.47`. It doesn't search your system `PATH`.
Run `(cd "$TOOLS" && mise trust && mise -E h8 install)` once in the
[891flash checkout](https://github.com/fventuri/891flash) to populate the
shared cache for `build-patch`, `test-patch`, `test-h8`, `reproduce-voltmeter`
and `panel-splash`.

## Full H8 binutils and C compiler setup

1. **H8 binutils + Go packager (from `891flash`):**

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

After [Node setup](../CONTRIBUTING.md#setup), use `--assembly` to inspect the two short stock CW selector disassembly ranges on your terminal without installing `891flash` or Docker. The width report itself does not need the disassembler:

```sh
mise -E h8 install
mise -E h8 run study cw-width "$MAIN" --assembly
```

This requires a native C/C++ build toolchain and `make` (Xcode Command Line Tools on macOS) to build `h8300-elf-objdump` from the pinned source archive. Output goes only to your terminal; nothing opens a serial port or modifies an image.

## Built-in MIT H8SX simulator and differential tests

All H8SX CPU simulation tasks automatically build and cache the clean-room MIT Rust ELF runner (`h8sx-elf-run` from [`rwjblue/ft891-sim`](https://github.com/rwjblue/ft891-sim), pinned in [`data/ft891-sim.toml`](../data/ft891-sim.toml) and built via [`tools/elfsim.ts`](../tools/elfsim.ts) / [`ft891study/elfsim.py`](../ft891study/elfsim.py)) — no separate GDB simulator install is needed:

```sh
mise run test-h8 --gcc-image ft891-h8-cc:16.2.1 \
  --main "$MAIN" --voltmeter-source "$TOOLS"
```

- Omit `--main "$MAIN"` to run the CW self-test and voltmeter fixtures without any Yaesu image.
- Omit `--voltmeter-source "$TOOLS"` to skip the voltmeter renderer comparison.
- No simulated ELF is a radio update. When `--main` is passed, the 62-byte stock selector and 30-byte cache decision stay in a temporary local test executable; only original test code lives in Git.

### Simulator gate check

Before accepting any simulation result, `test-h8` runs a mandatory simulator gate checking:

1. Deliberate simulator exit code `37`.
2. An absolute bit test with distinct address sentinels.
3. A single-register stack save/restore round trip.

Use `--sim /path/to/sim` (or `H8_SIM=/path/to/sim`) to test an alternative `h8300-elf-run`-compatible binary; a failing gate aborts the run rather than skipping.

## Testing a custom patch in H8 simulation

Note that `mise run test-h8` and `mise run panel-splash` are study-specific harnesses (CW/voltmeter and PANEL startup display), and `mise run test-patch` checks linking and `objcopy` layout without executing instructions on a CPU.

To execute your own freestanding H8SX patch or routine in the MIT simulator:

1. **Use the repo's startup and linker templates:**
   - [`tests/h8/start.s`](../tests/h8/start.s) — minimal H8SX entry point and simulator exit convention: set `r0h` to the exit code, `r0l = 0`, `r1 = 0xdead`, `r2 = 0xbeef`, then execute `sleep`.
   - [`tests/h8/semantics.s`](../tests/h8/semantics.s) — example assembly harness showing register/CCR seeding and exit-code assertions.
   - [`tests/h8/display.x`](../tests/h8/display.x) — example linker script placing sections at fixed H8SX ROM/RAM addresses for simulation.
2. **Assemble and link** with `h8300-elf-as` / `h8300-elf-ld -m h8300sxelf --no-relax` (from `mise where http:h8300-elf@2.47`).
3. **Run in `h8sx-elf-run`:**

   ```sh
   sim="$(mise exec -- python -c 'from ft891study.elfsim import build_elf_sim; print(build_elf_sim())')"
   "$sim" --h8300sx /tmp/your-test.elf
   ```

   `h8sx-elf-run` (built from pinned [`rwjblue/ft891-sim`](https://github.com/rwjblue/ft891-sim)) also supports `--watch-cycles-int` and `--watch-pc-int` (used by [`ft891study/splashsim.py`](../ft891study/splashsim.py) to bound execution and verify execution reached exact target PCs). Keep any ELF containing slices of Yaesu firmware strictly outside this Git checkout (`.elf` and `.o` are blocked by `tools/check-public-files.ts`).

## Next steps

- Ready to compile a patch spec into `891flash` JSON? See [Building patches from specs](patch-specs.md).
- Want to see concrete C-to-image case studies? See [Voltmeter C reproduction](studies/voltmeter-c.md) and [PANEL 01-01 startup display](studies/panel-splash.md).
