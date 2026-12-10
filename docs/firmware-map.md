# Firmware address map

The checked-in tables cover [MAIN 01-10](../data/map/MAIN-01-10.tsv) and [PANEL 01-01](../data/map/PANEL-01-01.tsv). The board and version in each filename select the decoded image size and SHA-256 from the [stock release profile](../data/stock-2022-12.toml). The two boards have separate address spaces, even when a number is the same. No firmware image is needed to read the map.

```sh
mise run study map
mise run study map --board PANEL --evidence cpu
mise run study map --coverage
```

The listing is tab-separated, with board and version before the map columns. Coverage counts every row under its evidence category. For flash coverage, it divides the non-erased bytes in top-level sized `code` and `data` rows by the decoded size minus the bytes in `free` ranges. Erased bytes count in neither number. Nested rows don't add bytes, including allocations for upstream patches within erased stock flash. Unsized rows don't add bytes either. This measures what's mapped, not how much has been independently verified or run.

## Add a row

1. Pick the table for the exact stock board, version and decoded digest. Use a decoded file offset for flash, or a CPU address for RAM or I/O. A simulator-only placement or an offset into a separate storage device isn't a stock flash location.
2. Add one line with seven tab-separated fields. Leave `size` blank when only the location is known; don't infer an extent from the next row. Use the best [evidence](sources.md) for what the row claims. Another project's result, even a bench result, starts as `upstream` unless it has been checked here.
3. Sort by address, largest size first at the same address, with unsized rows last. Ranges include their start and exclude their end. They can contain smaller ranges but can't partially overlap. Use one row for each address/size pair; use its note for aliases or context.
4. Run `mise run check`. It lints both tables and verifies that the reader and linker addresses still have rows. The check doesn't establish that a new claim is correct; cite the observation that does.

| Column | Content |
| --- | --- |
| `address` | `0x` followed by lower-case hex. |
| `size` | Positive decimal byte count, or blank for an unknown extent. |
| `kind` | `code`, `data`, `free` (erased flash), or `label` inside the image; `ram` or `io` outside it. A `label` names an address, such as an instruction operand or a range boundary, without defining data or identifying a function. Its size, if known, is not counted as coverage. |
| `name` | Unique within the board: a lower-case letter, then lower-case letters, digits or underscores. |
| `evidence` | `manual`, `stock-binary`, `cpu`, `bench`, or `upstream`. |
| `source` | An existing path relative to the repository root, or an HTTPS URL. Pin GitHub links to the full 40-character commit. |
| `note` | Optional original explanation. Keep the final tab even when the note is blank. |
