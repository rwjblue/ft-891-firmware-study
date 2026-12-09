# Contributing

Use [mise](https://mise.jdx.dev/) for the pinned Python and Ruff toolchain. The command-line reader and tests use only Python's standard library.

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

## Add a finding

State the board, version, operator gesture and evidence category. Keep source links and precise, reproducible observations near the finding. If a model, simulated input or another project's bench result is involved, say which parts did **not** run. Add a small synthetic counterexample when introducing a new parser or inference. The research and tools ship from the checkout; there is no package or tagged release process.
