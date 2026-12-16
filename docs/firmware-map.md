# Firmware address map

The checked-in maps record known addresses, ranges, original names, and evidence for **MAIN `01-10`** ([base table](../data/map/MAIN-01-10.tsv), [topic tables](../data/map/MAIN-01-10/)), **PANEL `01-01`** ([base table](../data/map/PANEL-01-01.tsv), [topic tables](../data/map/PANEL-01-01/)), and **DSP `02-05`** ([base table](../data/map/DSP-02-05.tsv), [topic tables](../data/map/DSP-02-05/)).

Each board's map combines `data/map/<BOARD>-<VERSION>.tsv` and every `*.tsv` directly inside `data/map/<BOARD>-<VERSION>/`. The board and version select the decoded image base, size, and SHA-256 from [`data/stock-2022-12.toml`](../data/stock-2022-12.toml). MAIN, PANEL, and DSP have **separate address spaces**, even when a hex number is the same. No firmware image is needed to read or query the maps.

After [setup](../CONTRIBUTING.md#setup) (`mise install` then `mise run setup`), these queries run offline without Python:

```sh
mise run study map
mise run study map --board PANEL --evidence cpu
mise run study map --coverage
mise run study progress
```

`study map` prints a tab-separated table prefixed with `board` and `version`. `study map --coverage` counts rows by [evidence level](sources.md#evidence-levels) and calculates non-erased flash coverage by dividing top-level sized `code` and `data` bytes by `decoded_bytes - free`. Erased bytes (`free`) and nested rows (such as upstream patch-cave allocations inside erased stock flash) do not add bytes. Unsized rows also contribute 0 bytes to `--coverage`, so use `mise run study progress` (and [Progress & status](status.md)) to see both public map bytes and static function/call-graph naming shares together.

## Compare the Node reader

`mise run study map` and `mise run study progress` use Node after [setup](../CONTRIBUTING.md#setup). Read-only reports validate every board before filtering. Progress compares the [raw table digest](#export-digest-map_sha256) with each snapshot and requires `format_version` to be the integer `1`, not `true` or `1.0`. The same command handles `progress --help` and [snapshot updates](ghidra-decomp.md#refreshing-public-progress-snapshots); it never installs dependencies or retries with Python.

Top-level help and the study commands other than `map`, `progress`, and `fram-verify` still use Python. To compare a report with the Python reader, run:

```sh
mise run study progress --board PANEL
mise exec -- python -m ft891study progress --board PANEL
```

[The Node test suite](../tools/README.md) checks reports, diagnostics and snapshot updates against public inputs and synthetic fixtures without launching Python. The direct `node tools/study-progress.ts` entry point is read-only unless explicitly given the leading `--allow-update` switch that the `mise` task supplies.

## Schema

Each TSV file has seven tab-separated columns:

| Column | Content |
| --- | --- |
| `address` | `0x` followed by lower-case hex (decoded image address for image kinds; CPU address for `ram`/`io`). |
| `size` | Positive decimal byte count, or blank when only the location is known. Do not infer an extent from the next row. |
| `kind` | `code`, `data`, `free` (erased flash or unloaded L2 RAM), or `label` inside the board's decoded image `[image_base, image_base + decoded_bytes)` (`393,216 B` at `0` for MAIN/PANEL; `262,144 B` at `0x11800000` for DSP); `io` outside it; `ram` outside it (or nested inside a `free` span on writable RAM images such as DSP L2 SRAM where `image_writable = true`). A `label` names an address (such as an operand or range boundary) without defining data or a function, and is excluded from coverage. |
| `name` | Unique within the board: lower-case letter followed by lower-case letters, digits, or underscores (`[a-z][a-z0-9_]*`). |
| `evidence` | One of the five canonical [evidence levels](sources.md#evidence-levels): `manual`, `stock-binary`, `cpu`, `bench`, or `upstream`. |
| `source` | An existing repository-relative file path, or an `https://` URL. GitHub links must pin a full 40-character commit SHA. |
| `note` | Optional original explanation (never paste disassembly, vendor strings, or decompiled C). Keep the final tab even when blank. |

### Ordering and overlap rules

- Sort each file by `address` ascending, largest `size` first at the same address, with unsized rows last.
- Ranges are half-open `[address, address + size)`. Smaller ranges may nest cleanly inside a larger range, but partial overlaps are rejected — even across different topic tables for the same board.
- Names and `(address, size)` pairs must be unique across all files for a board; use `note` for aliases or extra context.

## Contributing analyzed symbols

To add newly analyzed functions, RAM globals, or data tables from a private Ghidra session or `decomp-export` run:

1. **Choose the right topic table:** Keep chip registers in `registers.tsv` and interrupt vectors in `vectors.tsv`. Put new subsystem findings in a topic table under `data/map/<BOARD>-<VERSION>/<topic>.tsv` (for example `cat.tsv` or `display.tsv`), leaving existing base rows in place.
2. **Pick the honest `evidence` level and `source`:**
   - Static reading of verified decoded stock code in Ghidra/disassembly uses `stock-binary`. Keep the `name` and `note` proportional to what the static control flow actually proves (for example, name a routine for its observed register writes or call role rather than guessing unproven RF behavior).
   - If you verified a behavior by executing the stock routine in a repeatable CPU harness (H8SX or C674x), use `cpu` for that behavior. Describe the initial state and limits. A host model or a completed decompilation alone is not enough.
   - Any claim copied from `891flash` or `ft891-internals` — even an upstream bench result — starts as `upstream` until independently checked here. Note that MAIN's base table currently includes both upstream stock symbols and upstream patch-cave allocations inside `0x2f130`–`0x2fe00` (inside `stock_erased_tail`); keep new upstream patch placements clearly labeled as patch allocations in their `note` (and remember `stage_map()` demotes non-`free` rows inside `free` spans to `label` during Ghidra export).
   - Point `source` at the study doc or test file in this repo that documents the observation (or a new short note under `docs/`), or a pinned 40-character GitHub commit URL for upstream references.
3. **Validate locally:** Run `mise run check`. It lints all map files, checks sort/nesting/source rules, and verifies that in-tree readers and PANEL linker scripts still have matching map rows. (`check` validates format and consistency, not truth — cite the observation that backs your claim.)
4. **Verify propagation in private `decomp-export` (optional):** After committing, re-run `mise run decomp-export` into your private decomp repo and `git diff` to confirm callers and data references picked up your new names.

### How map rows drive Ghidra (`ghidra-project` and `decomp-export`)

Both [`ghidra-project`](ghidra-decomp.md#create-an-interactive-ghidra-project-ghidra-project) (default mapped mode) and [`decomp-export`](ghidra-decomp.md#export-decompiled-c-privately-decomp-export) stage the merged map via `firmware_map.stage_map()` and apply it in `SetupH8sx.java` (or `SetupC674x.java` for DSP) + `ExportDecomp.java`:

| Map `kind` | Behavior in Ghidra / `decomp-export` |
| --- | --- |
| `code` | Outside `free` spans: after auto-analysis, creates a function if none exists at that entry point and renames it to `name` (`name_source = map`), attaching `note` as a leading comment in exported `.c`. Interior `code` rows (inside an existing function body) remain labels. |
| `data` | Outside `free` spans: top-level sized rows become Ghidra `byte[size]` arrays before auto-analysis (protecting tables from being disassembled as code) and receive global labels. Nested rows add labels without overlapping Ghidra data items. |
| `io` | Named globally; 1-, 2-, and 4-byte rows in volatile I/O blocks are typed as unsigned integers so interior byte accesses resolve to the containing register. |
| `ram` | Named in the global namespace (preserved even when nested inside a writable `free` L2 span on DSP; `ram` references in `data-refs.tsv` resolve against these names). |
| `label` / `free` | Placed in Ghidra's `MapLabels` namespace so landmarks or patch caves in erased flash never accidentally rename an auto-created function. Non-`free`, non-`ram` rows inside a `free` span are automatically demoted to `label` before Ghidra runs. |

## Chip registers and vectors

The [shared register table](../data/h8sx1653/registers.tsv) comes from the [Renesas H8SX/1653 Group Hardware Manual](https://www.renesas.com/en/document/mah/h8sx1653-group-hardware-manual), Rev. 1.00 (2005-09-08), REJ09B0219-0100, §23.1 (printed pp. 878–888). Each board gets the same 370 register entries inside the I/O ranges mapped by [`SetupH8sx.java`](../tools/ghidra/SetupH8sx.java), plus the two watchdog word-write access aliases from §13.6.1, Figure 13.4 (372 rows total).

- `size` is the register's bit width divided by 8, not the peripheral bus width.
- `io_` names follow the manual's abbreviations (qualified by module or address when repeated).
- An entry documents the H8SX/1653 silicon, not whether MAIN or PANEL actually uses that peripheral. Addresses not described in the manual are never given invented names.

To re-extract the register table from your local manual PDF (kept outside all checkouts):

```sh
uv run --no-project --with pymupdf==2.2 python -c \
  'import sys, pymupdf; print("\f".join(p.get_text(sort=True) for p in pymupdf.open(sys.argv[1])))' \
  "$MANUAL_PDF" > "$MANUAL_TEXT"
mise exec -- python -m tools.h8sx1653_registers extract "$MANUAL_TEXT" > "$REGISTER_TSV"
diff -u data/h8sx1653/registers.tsv "$REGISTER_TSV"
mise exec -- python -m tools.h8sx1653_registers generate
```

For interrupt vector names (`vectors.tsv`), use H8SX/1653 Manual §4.2 (Table 4.2) and §5.5 (Table 5.2). In each decoded image, vector slot *n* starts at file offset `4 * n` (4-byte big-endian word; top byte ignored by the CPU). Group slots sharing the same handler address into one row and list the slots in `note`. A named vector target proves where the stock table points, not whether that interrupt fires on a radio. The `vector_table` data row covers all 1,024 bytes while Ghidra retains the individual pointer types.

## Export digest (`map_sha256`)

Both private `MANIFEST.toml` receipts and public [`data/progress/`](../data/progress/) snapshots pin `map_sha256`, computed by hashing the base table and all topic tables for that board in lexicographic order of their UTF-8 relative paths (each path and raw file payload length-prefixed as an 8-byte big-endian integer). This detects any addition, removal, rename, or edit independently of checkout location.
