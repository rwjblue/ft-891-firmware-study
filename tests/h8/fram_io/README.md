# `fram_io` H8SX CPU simulation

Differentially verifies the original C99 behavioral model ([`c/fram_io.c`](../../../c/fram_io.c)) against **550 bytes of real stock MAIN `01-10` SPI FRAM driver code** executed in GNU H8 simulator (`h8300-elf-run`).

## Stock slices executed

| Symbol | Address | Size | Role |
| --- | --- | --- | --- |
| `fram_read_byte` | `0x003762` | 58 B | Single-byte SPI FRAM read (`0x03`), IRQ2 masked |
| `fram_read_block` | `0x00379c` | 70 B | Watchdog + `r2`-byte SPI FRAM read into `er3` |
| `fram_write_byte` | `0x0037e2` | 154 B | Unprotect (`WREN`/`WRSR 0x02`), single-byte write (`0x02`), re-protect (`WRSR 0x0e`/`WRDI`) |
| `fram_write_block` | `0x00387c` | 160 B | Watchdog + unprotect + `r2`-byte SPI FRAM write from `er3` + re-protect |
| `fram_spi_write_byte` | `0x00391c` | 56 B | Bit-banged MSB-first SPI byte transmit on Port F (`PF1` MOSI, `PF3` SCK) |
| `fram_spi_read_byte` | `0x003954` | 52 B | Bit-banged MSB-first SPI byte receive on Port F (`PF4` MISO, `PF3` SCK) |

## What this simulation tests (**768** permutations)

- **All 256 byte values (`0x00`–`0xFF`)** through `fram_spi_write_byte` and **all 256 byte values (`0x00`–`0xFF`)** through `fram_spi_read_byte` (512 vectors), verifying MSB-first bit ordering.
- **`fram_read_byte` & `fram_write_byte`** (64 + 64 vectors) across boundary/wraparound addresses (`0x0000`, `0x00FF`, `0x0100`, `0x5800`, `0x5804`, `0x7FFF`, `0xFFFE`, `0xFFFF`), `io_ier` IRQ2 states, and `io_pfdr` upper-bit preservation.
- **`fram_read_block` & `fram_write_block`** (64 + 64 vectors) across lengths `1..16`, wraparound addresses, buffer-tail canary preservation, watchdog invocation counts, and exact wire-level SPI event transcripts (`/CS`, `/WP`, `MOSI`/`MISO`, `IRQ2`).
- **Register & ABI contract:** verifies `r1` post-increment (16-bit wrap), `r2` decrement to `0` (block) vs. preserved (byte), `er3` advance by `count` (block) vs. preserved (byte), and `er4`–`er6` + `er7` preservation.

## Stubbed boundary (NOT proven here)

- **`watchdog_service` (`0x02c888`):** stubbed to count calls and preserve `r1`/`r2`/`er3`/`er4`–`er6` while clobbering `er0`.
- **`fram_spi_short_delay` (`0x02a862`):** hooked as a wire-level SPI Mode 3 monitor and virtual MISO responder on `io_pfdr` (`0xffff5e`) / `io_portf` (`0xffff4e`), preserving all registers.
- **Physical SPI FRAM silicon (`bench = 0`):** real chip timing, back-to-back opcode acceptance without `/CS` deassertion (`WREN`→`WRSR`, `WRSR`→`WRDI`), power-loss endurance, and real IRQ2 latency are not tested by simulation.

## How to run

```bash
# Offline host C behavioral tests (no Yaesu firmware required)
mise run test-c

# Differential H8SX simulation against stock MAIN 01-10
mise -E h8 -E sim run test-fram-io -- --main /path/to/AH065_M_V0110.bin
```
