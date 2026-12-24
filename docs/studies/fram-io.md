# MAIN `01-10` SPI FRAM I/O behavioral model (`fram_io`)

This study documents and differentially verifies the six-routine bit-banged SPI FRAM driver in stock **MAIN `01-10`** (`0x003762`–`0x003987`, 550 bytes) — the persistence primitive called by every FRAM-backed stock setting and custom patch.

## Verified register & protocol contracts (`cpu`)

| Routine | Address | Inputs | Outputs / Register side effects | Watchdog |
| --- | --- | --- | --- | --- |
| `fram_read_byte` | `0x003762` | `r1` = 16-bit FRAM address | `r0l` = byte read; `r1 = (r1 + 1) & 0xFFFF`; `r2`, `er3`, `er4`–`er6` preserved | No |
| `fram_read_block` | `0x00379c` | `r1` = address, `r2` = count (`>= 1`), `er3` = dst | `r0l` = last byte read; `r1 += count`; `r2 = 0`; `er3 += count`; `er4`–`er6` preserved | Yes (1×) |
| `fram_write_byte` | `0x0037e2` | `r0l` = byte, `r1` = 16-bit FRAM address | `r0l = 0`; `r1 = (r1 + 1) & 0xFFFF`; `r2`, `er3`, `er4`–`er6` preserved | No |
| `fram_write_block` | `0x00387c` | `r1` = address, `r2` = count (`>= 1`), `er3` = src | `r0l = 0`; `r1 += count`; `r2 = 0`; `er3 += count`; `er4`–`er6` preserved | Yes (1×) |
| `fram_spi_write_byte` | `0x00391c` | `r0l` = byte | Shifts 8 bits MSB-first on `io_pfdr` bit 1 (`MOSI`) / bit 3 (`SCK`); leaves `r0l = 0` | No |
| `fram_spi_read_byte` | `0x003954` | none | Shifts 8 bits MSB-first from `io_portf` bit 4 (`MISO`) into `r0l` | No |

Key patch-authoring invariants proven against stock bytes:

- **Non-zero block count required:** both `fram_read_block` and `fram_write_block` use a post-test decrement loop (`dec.w #1, r2; bne`). Passing `r2 == 0` underflows and runs 65,536 iterations.
- **Unconditional IRQ2 mask/unmask:** all four high-level routines clear `io_ier+1` (`0xffff35`) bit 2 on entry and unconditionally set bit 2 on exit without saving its prior state.
- **Three-phase write protection framing:** `fram_write_byte` and `fram_write_block` assert `/CS` (`PF0=0`), send `WREN (0x06)`, raise `/WP` (`PF2=1`), send `WRSR (0x01, 0x02)`, deassert `/CS` + delay; re-assert `/CS`, send `WRITE (0x02)` + 16-bit address + payload, deassert `/CS` + delay; re-assert `/CS`, send `WRSR (0x01, 0x0e)`, lower `/WP` (`PF2=0`), send `WRDI (0x04)`, and deassert `/CS`.
- **Port F upper bits preserved:** bits `7..4` of `io_pfdr` (`0xffff5e`) survive untouched across every transaction.

## Verification

- **Host C model:** [`c/fram_io.h`](../../c/fram_io.h), [`c/fram_io.c`](../../c/fram_io.c), [`tests/fram_io_test.c`](../../tests/fram_io_test.c) (`mise run test-c`).
- **H8SX differential suite:** [`tests/h8/fram_io/README.md`](../../tests/h8/fram_io/README.md), [`tools/h8-sim/fram-io.ts`](../../tools/h8-sim/fram-io.ts) — **768** vectors matched bit-for-bit against stock `AH065_M_V0110.bin` (`0x003762`–`0x003987`, 550 B) in `h8sx_elf_run`.
- **Offline CI coverage:** [`tests/fram-io-sim.test.ts`](../../tests/fram-io-sim.test.ts) (`mise run check`).
- **Hardware status:** [P2 survived a restart](../bench-2026-12-12.md). That does not identify storage addresses or verify the FRAM model, silicon timing or endurance.
