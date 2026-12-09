# Contributing

Use [mise](https://mise.jdx.dev/) for pinned Python and Ruff, plus a host C compiler for the portable C tests. The Python tools use only the standard library.

```sh
mise trust
mise install
mise run study --help
mise run test
mise run check
```

`check` runs the tests, lint, format and a public-file inventory. Both macOS and Linux CI run it without vendor files, radio access or credentials. Keep local research inputs **outside** the checkout. Do not commit firmware, PDFs, disassembly, device settings, captures with personal data, or Ghidra databases. Tests construct fictional records in memory; don't replace them with slices from real images.

## Check the Operating Manual

With Poppler's optional `pdftotext` and the [cited English edition](docs/sources.md), keep page breaks enabled:

```sh
pdftotext -layout "/path/to/FT-891 Operating Manual.pdf" "/tmp/ft891-manual.txt"
mise run study menus "$MAIN" --manual-text /tmp/ft891-manual.txt --id 18-03
```

This checks **all 159 IDs on the corresponding printed pages** even when only one output row is requested. It compares sets because some rows are printed out of numeric order. Comparing IDs doesn't establish that titles or default values are identical.

## Read the CW selector

The base toolchain is enough to cross-check both width tables. For the two short assembly ranges in the CW study, install the opt-in build of GNU Binutils. It needs a native C/C++ build toolchain and make; on macOS use the Command Line Tools. The mise lock pins the source archive. This builds an H8 reader for the host, not firmware for a radio.

```sh
mise -E h8 install
mise -E h8 run study cw-width "$MAIN" --assembly
```

The output goes to your terminal. Nothing opens a serial port, changes an image or starts a flasher.

## Ghidra for the receive DSP

The [default mise toolchain](mise.toml) pins [Ghidra 12.2](https://github.com/NationalSecurityAgency/ghidra/releases/tag/Ghidra_12.2_build), [ghidra-c6000 v1.3.0](https://github.com/geepot/ghidra-c6000/releases/tag/v1.3.0) built for that exact release, and Temurin JDK 25. The archives are checksum-verified; the extension is installed into a dedicated mise copy of Ghidra. No system JDK, manual plugin install, or TI software is needed.

After `mise install` on macOS or Linux:

```sh
mise exec -- ghidraRun    # launch the GUI
mise run test-ghidra      # run the headless smoke test
```

For headless jobs, `mise where http:ft891-ghidra` prints the installation directory containing `support/analyzeHeadless`. Keep any real Ghidra projects outside Git.

The [smoke test](tests/ghidra/C674xFirSmoke.java) assembles a two-tap floating-point filter in Ghidra and steps the C6000 instructions in its emulator. It checks the impulse response and two overlapping nonzero samples. It uses a temporary project with synthetic input, not Yaesu code or a cross-compiled C program. Passing verifies these instructions, **not** cycle timing or the radio’s receive passband. `mise run check` does not run this smoke test.

## Target C and local image reproduction

See [the C build and evidence guide](docs/c-source.md) for the 891flash mise toolchain, optional GDB simulator, H8 differential tests and local-only voltmeter image reproduction. Do not commit the output pair. `mise run check` includes host C checks for CW and every two-byte voltmeter input. The optional H8 display integration needs public upstream source but no vendor input. Only the stock CW comparison and final update-file reproduction need private inputs.

For [spec-based patches](docs/c-source.md#build-a-patch-from-a-spec), `mise run test-patch` checks the optional H8 link without firmware. Never commit image-backed JSON; its `expect` fields contain stock bytes.

## Add a finding

State the board, version, operator gesture and evidence category. Keep source links and precise, reproducible observations near the finding. If a model, simulated input or another project's bench result is involved, say which parts did **not** run. Add a small synthetic counterexample when introducing a new parser or inference. The research and tools ship from the checkout; there is no package or tagged release process.
