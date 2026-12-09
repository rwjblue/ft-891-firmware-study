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

## Ghidra for MAIN, DSP and PANEL

The [default mise toolchain](mise.toml) pins [Ghidra 12.2](https://github.com/NationalSecurityAgency/ghidra/releases/tag/Ghidra_12.2_build), [ghidra-c6000 v1.3.0](https://github.com/geepot/ghidra-c6000/releases/tag/v1.3.0) for DSP, [Ghidra-Rare H8 v1.1.0](https://github.com/aleph-void/Ghidra-Rare/releases/tag/v1.1.0) for MAIN and PANEL, and Temurin JDK 25. The checksum-verified extensions go into a dedicated mise install. On macOS and Linux ARM64, mise builds the native decompiler from the pinned release with `make` and a host C++ compiler (the Xcode Command Line Tools on macOS). No H8 toolchain is needed.

```sh
mise exec -- ghidraRun    # launch the GUI
mise run test-ghidra      # run the headless smoke tests
```

The [DSP smoke test](tests/ghidra/C674xFirSmoke.java) checks floating-point emulation of a two-tap filter. The [H8SX smoke test](tests/ghidra/H8sxSmoke.java) checks vector setup, disassembly, two emulated branches and decompilation. Both use synthetic code and data, not Yaesu firmware. Neither runs in `mise run check`.

To prepare a project from a decoded image you are permitted to study:

```sh
mise run ghidra-project MAIN "$MAIN" "$HOME/ft891-main"
mise run ghidra-project PANEL "$PANEL" "$HOME/ft891-panel" --convention __regparam2
```

The board's size and SHA-256 must match the [stock profile](data/stock-2022-12.toml). Choose a new directory with an existing parent outside Git and jj. Ghidra doesn't accept dot-prefixed path components. The task imports at address zero, types the 256 vector slots as pointers, and seeds functions for in-image targets beyond the vector table. It adds uninitialized RAM and I/O using the [H8SX/1653 hardware manual](https://www.renesas.com/en/document/mah/h8sx1653-group-hardware-manual) (§3.4, §4.2 and Figure 2.4), then runs auto-analysis. Open the reported `.gpr` with the pinned Ghidra. Don't commit the project or export its decompiled code here.

Omit `--convention` to keep the module's GCC default (`__stdcall`). Set it to `__regparam2` or `__regparam3` to make that Renesas convention the program default; the task doesn't infer a convention from the board. For other headless jobs, `mise where http:ft891-ghidra` locates `support/analyzeHeadless`.

## Target C and local image reproduction

See [the C build and evidence guide](docs/c-source.md) for the 891flash mise toolchain, optional GDB simulator, H8 differential tests and local-only voltmeter image reproduction. Do not commit the output pair. `mise run check` includes host C checks for CW and every two-byte voltmeter input. The optional H8 display integration needs public upstream source but no vendor input. Only the stock CW comparison and final update-file reproduction need private inputs.

For [spec-based patches](docs/c-source.md#build-a-patch-from-a-spec), `mise run test-patch` checks the optional H8 link without firmware. Never commit image-backed JSON; its `expect` fields contain stock bytes.

## Add a finding

For an address or range, see [how to add a firmware map row](docs/firmware-map.md#add-a-row).

State the board, version, operator gesture and evidence category. Keep source links and precise, reproducible observations near the finding. If a model, simulated input or another project's bench result is involved, say which parts did **not** run. Add a small synthetic counterexample when introducing a new parser or inference. The research and tools ship from the checkout; there is no package or tagged release process.
