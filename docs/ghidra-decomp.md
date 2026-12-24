# Ghidra setup and private decompilation

This guide covers installing and running Ghidra for FT-891 reverse engineering, preparing interactive MAIN/PANEL/DSP projects, exporting deterministic per-function C privately, inline jump-table recovery, and refreshing public progress snapshots.

## Pinned Ghidra toolchain

The [default mise toolchain](../mise.toml) pins:

- [Ghidra 12.2](https://github.com/NationalSecurityAgency/ghidra/releases/tag/Ghidra_12.2_build) + Temurin JDK 25
- [Ghidra-Rare H8 v1.1.0](https://github.com/aleph-void/Ghidra-Rare/releases/tag/v1.1.0) (`http:ft891-h8`) for **MAIN** and **PANEL** (Renesas H8SX/1653)
- [ghidra-c6000 v1.3.0](https://github.com/geepot/ghidra-c6000/releases/tag/v1.3.0) for **DSP** (TI TMS320C674x / C6000)

The current study build, `cpkt.10`, retains the `cpkt.3` decoder corrections
and recompiles the little-endian C6000 decoder in its own mise installation.
A compact packet header could otherwise match an ordinary software-loop
instruction and stop a delay window at
`0x1180c2fa` on DSP 02-05. The [installer](../mise/install-ghidra-c6000.ts)
checks the upstream source digest before excluding headers from `SPLOOP`,
`SPLOOPD` and `SPLOOPW`.

The packet compiler also marks register branches as terminal. The upstream
register `BNOP` decoder handles an unconditional return in that context,
but rejects the conditional form at DSP `0x1180f414`. The study lets the
existing predicated form handle both contexts, preserving the skipped
return's fallthrough and keeping unconditional terminal returns separate.
See [the RX queue check](dsp.md#executing-uart0-receive-pops).

The installer also rebuilds the packet compiler in the copied C6000
module from the checked [stable v1.3.0 source](https://github.com/geepot/ghidra-c6000/commit/aadef295d203f4e6eca894431b5ea0416880cd4d).
It retains the `cpkt.4` adaptation of [upstream fix `7598072`](https://github.com/geepot/ghidra-c6000/commit/7598072a59978f9bdb82bab737d87f5d14fce504):
at an ordinary direct return, a pending signed `INTSP` no longer blocks
landing if its already-sampled E1 enable is proved false.

A separate local study addition in `cpkt.5` accepts `SUBSP` issued in the
landing packet only when that packet's pre-commit E1 facts prove it disabled.
Older `SUBSP` flights and other pending effects still block the return; the
compiler does not reread aged predicates or add cycles.

`cpkt.7` admits full-width `MPY32U` in supported little-endian C674x
schedules. It samples the operands and enable in E1 and writes both result
words together in E4. The compiler refuses unsupported write-port and
cross-path combinations. In particular, an issuing cross-path multiply
counts phase-active reads from older instructions as well as issue peers:
readers may share one word, but a different word or a third reader is
refused. This is a scoped compiler check, not general pipeline support.

`cpkt.8` adds an executor-only frame for an original compact register
`BNOP` and its five delay packets. The frame requires a drained entry
and exact fixture ownership. It preserves the sampled indirect operand
and the original delayed effects, including the guarded load and final
`B4` write in the [stock runtime check](dsp.md#executing-the-no-argv-runtime-handoff).
The frame stops at the actual redirect, before issuing a successor. It
cannot activate a callable schedule or authorize continuation.

`cpkt.10` also provides a separate executor-only path for the [prepared
DSP entry through its first redirect](dsp.md#executing-the-first-startup-redirect).
It checks the authenticated stock image and fixture-owned window, steps
only that window, and stops before either successor issues. It does not
install a callable schedule or provide a continuation.

The installer preserves the upstream Apache-2.0 license and notices and
marks the modified source.

These are local corrections, not an upstream release. Run
`mise install --locked` and create a fresh project or export; existing
analysis is not rewritten. For rollback, use the pre-backport study revision's
`cpkt.3` pin, lock, and matching installer rather than editing an installed
copy. Private manifests distinguish the study build (`ghidra_build`) from the
upstream module version.

On macOS and Linux ARM64, `mise install` builds the native Ghidra decompiler from the pinned release using `make` and a host C++ compiler (Xcode Command Line Tools on macOS). No H8 cross-compiler is needed.

```sh
mise exec -- ghidraRun    # launch the Ghidra GUI
mise run test-ghidra      # run headless smoke tests (no firmware needed)
```

`mise run test-ghidra` runs synthetic headless smoke checks (zero Yaesu firmware),
including in the Linux and macOS Check jobs:

- [`C674xPacketSmoke.java`](../tests/ghidra/C674xPacketSmoke.java) — compact-header collisions, ordinary software loops, both predicate polarities of a register return, and the direct-return `INTSP` and fresh `SUBSP` boundaries (disabled return tails, enabled E4 writeback on fallthrough, and refusal cases), plus `MPY32U` result timing and cross-path admission, including active and expired reads from older instructions. It also checks the fixture-owned terminal `BNOP` frame, both guarded-load outcomes, and the separate first-redirect frame and its refusal cases.

- [`C674xFirSmoke.java`](../tests/ghidra/C674xFirSmoke.java) — TI C674x floating-point emulation of a two-tap FIR filter.
- [`H8sxSmoke.java`](../tests/ghidra/H8sxSmoke.java) — H8SX vector setup, disassembly, two emulated branches, and decompilation.
- [`SyntheticDecomp.java`](../tests/ghidra/SyntheticDecomp.java) — map labels, notes, byte accounting, cross-references, and strings.
- [`SyntheticNoReturn.java`](../tests/ghidra/SyntheticNoReturn.java) — non-returning allowlist enforcement and caller instruction recovery.
- [`SyntheticInlineTables.java`](../tests/ghidra/SyntheticInlineTables.java) — inline jump-table protection and switch recovery for both `last-entry` and `return-to-parent` dispatchers, plus a saved interactive-project check exercising `ExportDecomp.java apply`.
- [`SyntheticC674xDecomp.java`](../tests/ghidra/SyntheticC674xDecomp.java) — TI C674x `SetupC674x.java` + `ExportDecomp.java` export at 32-bit L2 base `0x11800000` (verifying `0x1180/0x11800040.c`, byte accounting, and named L2 BSS `ram` symbol resolution inside a `free` span) plus a `--no-map` ISTP check confirming loaded targets are seeded without promoting unloaded low-L2 reset targets.

For custom headless scripts, `mise where http:ft891-ghidra` locates `support/analyzeHeadless`.

## Create an interactive Ghidra project (`ghidra-project`)

With a [decoded MAIN, PANEL, or DSP image](sources.md#decoding-local-main-panel-and-dsp-images) kept outside this repository:

```sh
mise run ghidra-project MAIN "$MAIN" "$HOME/ft891-main"
mise run ghidra-project PANEL "$PANEL" "$HOME/ft891-panel" --convention __regparam2
mise run ghidra-project DSP "$DSP" "$HOME/ft891-dsp"
```

By default, `ghidra-project`:

1. Verifies the image's exact byte size and SHA-256 against [`data/stock-2022-12.toml`](../data/stock-2022-12.toml).
2. Imports the binary at the board's `image_base` (`0x0` for MAIN/PANEL flash; `0x11800000` for DSP C674x L2 RAM) and runs the board's pre-analysis setup script, disabling Ghidra's built-in non-returning analyzers so only configured addresses stay non-returning:
   - **MAIN & PANEL (`SetupH8sx.java`):** Adds uninitialized RAM (`0xff2000`–`0xffbfff`) and volatile I/O blocks (`0xffea00`–`0xfffeff`, `0xffff20`–`0xffffff`) from the H8SX/1653 manual, types the 256 vector slots as 24-bit pointers, and seeds vector targets.
   - **DSP (`SetupC674x.java`):** Marks the 256 KiB L2 block `rwx`, maps `L1P_RAM`, `L1D_RAM`, `IO_C64P`, and `IO_PERIPH`, primes C64x+ 16-bit compact fetch-packet context via `C6000PacketContext.prime`, and seeds the 16 ISTP slots and their loaded L2 targets.
3. **Applies the checked-in [firmware map](firmware-map.md)** (labels, data arrays, and typed volatile I/O registers) — and on MAIN/PANEL **protects/recovers inline jump tables** before and after auto-analysis — then enforces the non-returning allowlist and names all mapped functions, matching `decomp-export`.
4. Delivers the finished `.gpr`/`.rep` into a new directory with an existing parent outside Git and jj. (Ghidra rejects dot-prefixed path components.)

Useful flags:

- `--convention {__stdcall,__regparam2,__regparam3}` — override an H8SX board's default calling convention (`__stdcall`; DSP uses `default`). See [Observed H8SX calling conventions](architecture.md#observed-h8sx-calling-conventions-and-abi) for why both H8SX boards default to `__stdcall`.
- `--no-map` — create a bare project without applying `data/map/`, typed I/O registers, or H8SX inline jump-table recovery (useful when testing raw Ghidra behavior).

Open the printed `.gpr` with `mise exec -- ghidraRun`. Never commit a Ghidra project (`.gpr`/`.rep`) to any Git repo.

### Board settings schema (`data/ghidra/*.toml`)

Per-board Ghidra settings live in [`data/ghidra/MAIN-01-10.toml`](../data/ghidra/MAIN-01-10.toml), [`data/ghidra/PANEL-01-01.toml`](../data/ghidra/PANEL-01-01.toml), and [`data/ghidra/DSP-02-05.toml`](../data/ghidra/DSP-02-05.toml):

| Key | Purpose |
| --- | --- |
| `language` | Ghidra processor/language ID (`h8sx:BE:32:advanced` for MAIN/PANEL, `C6000:LE:32:default` for DSP). |
| `image_base` | Load base address (`0` for MAIN/PANEL flash, `0x11800000` for DSP C674x L2 RAM). |
| `setup_script` | Pre-analysis Ghidra script (`SetupH8sx.java` or `SetupC674x.java`). |
| `calling_convention` | Default convention (`__stdcall`, `__regparam2`, `__regparam3`, or `default`). |
| `module` | Mise processor-module tool key (`http:ft891-h8` or `http:ft891-c6000`). |
| `non_returning` *(optional)* | List of hex addresses explicitly allowed to be non-returning (in addition to `inline_dispatcher.address`). |
| `[inline_dispatcher]` *(optional)* | `address` (byte selector), optional `word_address` (16-bit selector), combined expected `call_sites` count, and `out_of_range` policy (`"return-to-parent"` or `"last-entry"`). |

### DSP 02-05 boot table and C674x setup

Stock `AH065_V0205.dat` (`124,260 B`) is an unencrypted little-endian TI C674x boot table targeting internal 256 KiB L2 RAM (`0x11800000`–`0x1183ffff`):

- **12-byte header:** `[file_length: u32 (124,260), byte_checksum: u32 (0x00a65595 = sum(data[8:]) & 0xffffffff), entry_point: u32 (0x11816f00)]`.
- **8 loadable sections** (`124,180 B` total, all 4-byte aligned and non-overlapping inside L2 RAM) followed by a `0x00000000` terminator at EOF (`0x01e560`), leaving **5 unloaded L2 gaps** (`137,964 B` total, mapped in [`data/map/DSP-02-05/boot.tsv`](../data/map/DSP-02-05/boot.tsv)):

| L2 Range | Size (B) | Boot-table / Map entry | Role |
| --- | ---: | --- | --- |
| `0x11800000`–`0x11801fff` | 8,192 | `l2_unloaded_low` (`free`) | Unloaded L2 RAM below ISTP. |
| `0x11802000`–`0x118021ff` | 512 | Section 0 (`dsp_istp_table`) | 16-slot C674x ISTP vector table (file offset `0x000014`). |
| `0x11802200`–`0x118173ff` | 86,528 | Section 1 (`dsp_boot_sec1_text`) | Primary C674x code section containing entry `0x11816f00` (file offset `0x00021c`). |
| `0x11817400`–`0x1181aa0b` | 13,836 | Section 5 (`dsp_boot_sec5`) | Initialized data/tables (file offset `0x016fe8`). |
| `0x1181aa0c`–`0x1181aa0f` | 4 | `l2_unloaded_gap1` (`free`) | 4-byte alignment gap between sections 5 and 6. |
| `0x1181aa10`–`0x1181d08f` | 9,856 | Section 6 (`dsp_boot_sec6`) | Loaded section (file offset `0x01a5fc`). |
| `0x1181d090`–`0x1181eb57` | 6,856 | Section 2 (`dsp_boot_sec2`) | Loaded section (file offset `0x015424`). |
| `0x1181eb58`–`0x1181eb5f` | 8 | `l2_unloaded_gap2` (`free`) | 8-byte alignment gap between sections 2 and 3. |
| `0x1181eb60`–`0x1181ebe3` | 132 | Section 3 (`dsp_boot_sec3`) | Loaded section (file offset `0x016ef4`). |
| `0x1181ebe4`–`0x1181ec43` | 96 | Section 4 (`dsp_boot_sec4`) | Loaded section (file offset `0x016f80`). |
| `0x1181ec44`–`0x11833447` | 83,972 | `l2_unloaded_mid_bss` (`free`) | Unloaded L2 BSS/scratch RAM between sections 4 and 7. |
| `0x11833448`–`0x11834d23` | 6,364 | Section 7 (`dsp_boot_sec7`) | Loaded section (file offset `0x01cc84`). |
| `0x11834d24`–`0x1183ffff` | 45,788 | `l2_unloaded_high` (`free`) | Unloaded upper L2 RAM above section 7. |

- **16-slot ISTP vector table ([`vectors.tsv`](../data/map/DSP-02-05/vectors.tsv), `0x11802000`–`0x118021ff`):** [Isolated execution](dsp.md#executing-the-istp-vectors) checks the first transfer of each 32-byte trampoline (`cpu`), including restoration of B0 and SP. The setup script below only seeds addresses.
  - Slot 0 (`0x11802000`, `dsp_vec_reset`) → `0x11800020` (inside `l2_unloaded_low`).
  - Slot 1 (`0x11802020`, `dsp_vec_nmi_stub`) → `0x11802020` (self-branch loop); unused slots 2–3 (`0x11802040`–`0x11802060`) and 9–14 (`0x11802120`–`0x118021c0`) all branch to `0x11802020`.
  - Active ISRs: slot 4 (`0x11802080`) → `dsp_isr_int4` (`0x11812ae0`), slot 5 (`0x118020a0`) → `dsp_isr_int5` (`0x11803b98`), slot 6 (`0x118020c0`) → `dsp_isr_int6` (`0x1180f454`), slot 7 (`0x118020e0`) → `dsp_isr_int7` (`0x11812e20`), slot 8 (`0x11802100`) → `dsp_isr_int8` (`0x1180f6c0`).
  - Slot 15 (`0x118021e0`, `dsp_vec_int15`) → `dsp_entry_c_int00` (`0x11816f00`).
- After [Node setup](../CONTRIBUTING.md#setup), inspect or decode offline (writing the flat 256 KiB L2 RAM image outside any checkout) with:

  ```sh
  mise run study dsp /path/to/AH065_V0205.dat
  mise run study dsp /path/to/AH065_V0205.dat --decode /path/outside/repo/AH065_V0205.bin
  ```

- [`SetupC674x.java`](../tools/ghidra/SetupC674x.java) configures the L2 image block as `rwx`, maps C6746 `L1P_RAM`, `L1D_RAM`, `IO_C64P`, and `IO_PERIPH`, primes C64x+ 16-bit compact fetch-packet context via `C6000PacketContext.prime`, and automatically seeds all 16 ISTP slots and their loaded L2 targets (including `0x11816f00` and `INT4`–`INT8`, while excluding the unloaded low-L2 reset target `0x11800020` and zero-filled gaps) even when run with `--no-map`.
- [`C674xFlow.java`](../tools/ghidra/C674xFlow.java) runs automatically from `ExportDecomp.java` on `C6000:` programs (in both `ghidra-project` and `decomp-export`) to clear stray instructions inside unloaded `free` spans, mark architectural `B IRP`/`B NRP` interrupt returns, convert single-target constant `MVK/MVKH + B/BNOP <reg>` jumps (such as the 16 ISTP trampolines and `dsp_args_main -> dsp_main`) into direct tail calls, classify pure saved-`B3` and TI CGT `A3`-link (`c6xabi_push_rts`) returns, mark calls to out-of-line epilog helpers (`c6xabi_pop_rts`) as `CALL_RETURN` so callers do not bleed into adjacent functions, create `Function` objects for newly detached call targets, and propagate provably constant `AMR = 0` and unique constant `B14` (`DP`) near-data references. Note that `Removing unreachable block` warnings remain high on C674x because Ghidra prunes provably-false predicated delay-slot branches and dead circular-addressing (`AMR != 0`) branches.

## Export decompiled C privately (`decomp-export`)

To generate one C file per function plus sorted navigation indexes into a private directory (or a separate private Git companion repo such as `ft-891-firmware-decomp`):

```sh
mise run decomp-export MAIN "$MAIN" "$OUT"
mise run decomp-export PANEL "$PANEL" "$OUT"
mise run decomp-export DSP "$DSP" "$OUT"
```

Prerequisites and destination rules:

- Run from a **clean** study checkout — `decomp-export` checks `git status --porcelain=v1 --untracked-files=all`, so **any modified, staged, or untracked file** in this checkout aborts the export.
- `$OUT` must be outside this study repo and all of its Git worktrees / jj workspaces (and outside any other clone whose remote points to `rwjblue/ft-891-firmware-study`). Unlike `ghidra-project`, `$OUT` **may** be a separate private Git repository — that lets you `git diff` decompiled C before and after renaming symbols in `data/map/`.
- Each run starts from a temporary Ghidra project (deleted afterward), applies the [firmware map](firmware-map.md), recovers inline jump tables (on MAIN/PANEL), enforces the non-returning allowlist, and atomically replaces `$OUT/decomp/<BOARD>-<VERSION>/` (for example `$OUT/decomp/MAIN-01-10/`).

### Generated files under `$OUT/decomp/<BOARD>-<VERSION>/`

All files are sorted and free of timestamps so repeated exports from the same study commit are byte-identical:

- `0xXX/0xXXXXXX.c` (or `0xXXXX/0xXXXXXXXX.c` for 32-bit addresses such as DSP `0x1180/0x11802200.c`) — one decompiled C file per discovered function (mapped functions carry their map `note` as a leading comment; failed or timed-out functions get a placeholder).
- `MANIFEST.toml` — pins the study commit, decoded image and map digests, tool versions, settings, `[counts]`, used-flash `[bytes]` accounting, `[references]` naming shares, and decompiler `[warnings]` grouped by kind.
- `functions.tsv` — index of every function by address, size, name, `name_source` (`map` or `ghidra`), distinct callers, status (`ok`/`truncated`/`timeout`/`failed`; `truncated` retains partial output containing a bad-data or unimplemented halt), and relative `.c` path.
- `truncations.tsv` — private index of function entry, halt site and kind when the decompiler supplies a location. Use `functions.tsv` for counts: a truncated function may have multiple sites or none with address metadata.
- `noreturn.tsv` — every function treated as non-returning (`inline_dispatcher`, `settings`, or `thunk:0x...`).
- `undefined.tsv` — contiguous undefined byte ranges inside used flash (`decoded_bytes - free`).
- `calls.tsv` — resolved calls and inter-function tail jumps with caller/callee names and `callee_source`.
- `data-refs.tsv` — `read`, `write`, and `read_write` references from functions to `ram`, `io`, and non-code `flash` addresses, with map symbol resolution.
- `strings.tsv` — defined strings and 4+ byte printable ASCII runs in non-code used flash with incoming reference counts. *(Never copy `strings.tsv` into the public study repo.)*
- `priority.tsv` — ranks unnamed functions by distinct callers and unnamed `ram`/`io` addresses by reference count to guide reverse-engineering effort.

### The two-repo naming loop

Treat `$OUT/decomp/` as **generated, read-only output**:

1. Inspect `priority.tsv`, `functions.tsv`, `calls.tsv`, `data-refs.tsv`, and the private `.c` files in `$OUT`.
2. Add or refine names in this public repo's [`data/map/`](firmware-map.md#contributing-analyzed-symbols), run `mise run check`, and commit/land the change.
3. Re-run `mise run decomp-export` from the clean study commit into `$OUT` and inspect `git diff` in your private decomp repo to verify how the new names propagated through callers and data references.

Never commit decompiled C, disassembly, `strings.tsv`, or Ghidra projects to this public repo.

## Inline jump tables

Stock MAIN and PANEL firmware both use a helper routine to dispatch computed switches from an inline address table placed immediately after a `jsr` instruction. Without special handling, Ghidra tries to disassemble table bytes as instructions or loses the switch edges.

| Stock board | Dispatcher | Direct calls with checked inline tables | Selector above the last entry |
| --- | ---: | ---: | --- |
| MAIN `01-10` | `0x2a6aa` (R0L), `0x2a6ac` (R0) | 144 (143 byte selectors plus the 226-entry word switch at `0xd99c`) | Returns to the caller's caller (`return-to-parent`) |
| PANEL `01-01` | `0x8e00` | 3 (23 handler entries; 3 switches recovered) | Takes the final table entry (`last-entry`) |

[fventuri's MAIN notes](https://github.com/fventuri/ft891-internals/blob/156933cc63c55f244a45c2d22953d5cfb19d82d6/MAIN_FIRMWARE_ANALYSIS.md#L720) and [PANEL notes](https://github.com/fventuri/ft891-internals/blob/156933cc63c55f244a45c2d22953d5cfb19d82d6/PANEL_FIRMWARE_ANALYSIS.md) gave the entry addresses. Pinned stock-binary inspection confirmed both formats use the same maximum-index and 32-bit address fields, and CPU-only runs at MAIN `0xd242` and PANEL `0x2916` confirmed the different out-of-range behavior.

During both `ghidra-project` (default mapped mode) and `decomp-export`:

- `InlineH8sx.java` marks every checked table as integer data before auto-analysis, marks the dispatcher non-returning, attaches a Ghidra call fixup (`ft891_inline_dispatch` or `ft891_inline_dispatch_u16`), and adds explicit computed edges to every verified handler.
- After auto-analysis, `InlineH8sx.java recover` adds explicit jump-table overrides for switches the decompiler did not recover automatically. (A one-destination table need not render as a C `switch`.)
- An address immediately after an inline table is **not** assumed to belong to the caller — for example, MAIN's table for `0xd242` ends at `0xd2c8`, which is the separate target of `0xcfa2`. Only checked case edges and normal instruction flow are followed.

## Refreshing public progress snapshots

After a significant reverse-engineering milestone (for example, naming a subsystem or a large batch of high-fan-in functions) and regenerating your private decomp export, you can refresh the aggregate counts in [`data/progress/`](../data/progress/):

```sh
mise run study progress --update-from "$OUT"
mise run study progress
mise run check
```

The Node updater accepts `$OUT`, `$OUT/decomp`, or a single board directory `$OUT/decomp/<BOARD>-<VERSION>`. Add `--board MAIN`, `--board DSP`, or `--board PANEL` to refresh only one board. It reads `MANIFEST.toml`, `functions.tsv`, and `data-refs.tsv` without changing the export. It validates every selected snapshot against the stock profile before writing any of them and publishes only aggregate counts, tool versions, and digests — never C, disassembly, strings, or symbol names. Update snapshots at milestones rather than every small map PR to avoid unnecessary merge conflicts across concurrent branches.
