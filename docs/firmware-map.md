# Firmware address map

The checked-in maps cover MAIN 01-10 ([base table](../data/map/MAIN-01-10.tsv), [additional tables](../data/map/MAIN-01-10/)) and PANEL 01-01 ([base table](../data/map/PANEL-01-01.tsv), [additional tables](../data/map/PANEL-01-01/)). Each map combines `data/map/<BOARD>-<VERSION>.tsv` and every `*.tsv` directly inside `data/map/<BOARD>-<VERSION>/`. The board and version select the decoded image size and SHA-256 from the [stock release profile](../data/stock-2022-12.toml). The two boards have separate address spaces, even when a number is the same. No firmware image is needed to read the map.

```sh
mise run study map
mise run study map --board PANEL --evidence cpu
mise run study map --coverage
```

The listing is tab-separated, with board and version before the map columns. Coverage counts every row under its evidence category. For flash coverage, it divides the non-erased bytes in top-level sized `code` and `data` rows by the decoded size minus the bytes in `free` ranges. Erased bytes count in neither number. Nested rows don't add bytes, including allocations for upstream patches within erased stock flash. Unsized rows don't add bytes either. This measures what's mapped, not how much has been independently verified or run.

## Add a row

1. Pick the directory for the exact stock board, version and decoded digest. The chip registers belong in the generated `registers.tsv`; the vector table and its handlers belong in `vectors.tsv`. Put other new findings in a topic file under that board's directory. Leave existing base rows where they are.
2. Add one line with seven tab-separated fields. Use a decoded file offset for flash or a CPU address for RAM or I/O. Leave `size` blank when only the location is known; don't infer an extent from the next row. Use the best [evidence](sources.md) for what the row claims. Another project's result, even a bench result, starts as `upstream` unless it has been checked here.
3. Sort each file by address, largest size first at the same address, with unsized rows last. Ranges include their start and exclude their end. They can contain smaller ranges but can't partially overlap, even in different files. Names and address/size pairs must be unique across the board's files; use the note for aliases or context.
4. Run `mise run check`. It lints both maps and verifies that the reader and linker addresses still have rows. The check doesn't establish that a new claim is correct; cite the observation that does.

| Column | Content |
| --- | --- |
| `address` | `0x` followed by lower-case hex. |
| `size` | Positive decimal byte count, or blank for an unknown extent. |
| `kind` | `code`, `data`, `free` (erased flash), or `label` inside the image; `ram` or `io` outside it. A `label` names an address, such as an instruction operand or a range boundary, without defining data or identifying a function. Its size, if known, is not counted as coverage. |
| `name` | Unique within the board: a lower-case letter, then lower-case letters, digits or underscores. |
| `evidence` | `manual`, `stock-binary`, `cpu`, `bench`, or `upstream`. |
| `source` | An existing path relative to the repository root, or an HTTPS URL. Pin GitHub links to the full 40-character commit. |
| `note` | Optional original explanation. Keep the final tab even when the note is blank. |

## Chip registers and vectors

The [shared register facts](../data/h8sx1653/registers.tsv) come from the [Renesas H8SX/1653 Group Hardware Manual](https://www.renesas.com/en/document/mah/h8sx1653-group-hardware-manual), Rev. 1.00 (2005-09-08), REJ09B0219-0100, §23.1 (printed pp. 878–888). Each board gets the same 370 entries in the I/O ranges mapped by [`SetupH8sx.java`](../tools/ghidra/SetupH8sx.java). The size is the register's **number of bits** divided by eight, not the peripheral data bus width. `io_` names use the manual's abbreviations, with a module or address qualifier where needed to distinguish repeated abbreviations. An entry describes the chip, not whether a board uses that register. The generator also adds the two watchdog word-write addresses from §13.6.1, Figure 13.4. Those are access aliases, not additional registers; the map keeps the byte-wide register rows. Ghidra uses the widths in the volatile I/O ranges so a reference to an interior byte can resolve to the containing register. Addresses not described in the manual don't get invented register names.

To re-extract the facts, save the manual and the text outside all checkouts. With `uv` and PyMuPDF, preserve layout and page boundaries:

```sh
uv run --no-project --with pymupdf==2.2 python -c \
  'import sys, pymupdf; print("\f".join(p.get_text(sort=True) for p in pymupdf.open(sys.argv[1])))' \
  "$MANUAL_PDF" > "$MANUAL_TEXT"
mise exec -- python -m tools.h8sx1653_registers extract "$MANUAL_TEXT" > "$REGISTER_TSV"
diff -u data/h8sx1653/registers.tsv "$REGISTER_TSV"
mise exec -- python -m tools.h8sx1653_registers generate
```

For vector names, use §4.2, Table 4.2 and §5.5, Table 5.2. In each [verified decoded image](sources.md), slot *n* starts at file offset `4 * n`. Read its four bytes in big-endian order and ignore the top byte. Group the slots by their target address so the shared default target gets one row; its note lists the slots. A named target shows where the stock vector points, not whether the interrupt occurs on a radio. The `vector_table` data row covers the 1,024-byte table; Ghidra retains the individual pointer types.

## Export digest

The export receipt's `map_sha256` hashes the base table and all board shards in lexicographic order of their UTF-8 paths. For each table it hashes the UTF-8 relative path and then the raw file bytes, each prefixed with an eight-byte big-endian length. This covers additions, removals, renames and edits without depending on the absolute checkout path.
