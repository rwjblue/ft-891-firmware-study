# FT-891 Virtual Radio Simulator (`sim/`)

Clean-room MIT-licensed C99 H8SX/1653 simulator core and frontends for running user-supplied stock or patched FT-891 **MAIN `01-10`** and **PANEL `01-01`** firmware locally (never distributes Yaesu firmware).

## Architecture

- [`core/`](core/) — Zero-dependency freestanding C99 (`-std=c99 -Wall -Wextra -Werror -pedantic`) so the exact same engine builds natively for macOS/Linux TUI & scripted tests and compiles cleanly to WebAssembly (`wasm32`) for client-side browser demos.
  - [`core/h8sx.h`](core/h8sx.h), [`core/h8sx.c`](core/h8sx.c): H8SX/1653 CPU core (H8/300H base ISA + H8SX short immediates, generalized EAs, `MOVA`, `LDM.L`/`STM.L`, `RTS/L`/`RTE/L`, `BRA/S`, multi-bit shifts, exact `DAA`/`DAS`, Mode 0 & Mode 2 interrupt dispatch).
- [`tools/h8sx_elf_run.c`](tools/h8sx_elf_run.c) — Drop-in `h8300-elf-run --h8300sx`-compatible ELF runner built on `sim/core/h8sx.c`, allowing every existing H8SX differential harness in this repo to validate the MIT C99 CPU core directly against real stock firmware slices.
- [`tests/h8sx_test.c`](tests/h8sx_test.c) — Offline host unit tests (runs automatically in `mise run check`, zero firmware required).

## Verification status

- **Offline CI (`mise run check`):** Host unit tests covering ALU/flags, all 10,000 BCD pairs of `DAA`, multiply/divide/shifts/bit-ops, H8SX extensions (`01 7d`, `01 78`, `6a 30/38`, `79 74`, `7a 74`, `78 90 6b`, `03 8x`, `MOVA`, `RTS/L`, `RTE/L`, `BRA/S`), and Mode 0/Mode 2 IRQ entry & return.
- **Cross-checked against stock MAIN `01-10` + PANEL `01-01` via `h8sx_elf_run`:** All 12 existing H8SX suites (**6,022 differential vectors** across `key_dispatch`, `multi_knob`, `fram_io`, `toast_menu`, `key_softkey`, `tx_meters`, `vfo_swap`, `menu_items`, `panel_frame20`, `vfo_band_copy`, plus the 4-patch synthetic and 6-patch real-stock `patch_sim` stacks) match bit-for-bit.
