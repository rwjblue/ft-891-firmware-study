# `key_softkey` H8SX CPU simulation

Differentially verifies the original C99 behavioral model ([`c/key_softkey.c`](../../../c/key_softkey.c)) against **2,150 bytes of real stock MAIN `01-10` downstream key, soft-key, `[CLAR]`, and F-LIST grid dispatch code** executed in GNU H8 simulator (`h8300-elf-run`).

## Stock slices executed

| Symbol(s) | Address | Size | Role |
| --- | --- | --- | --- |
| `function_grid_cursor_to_func_id` | `0x0042e0`–`0x00433d` | 94 B | Maps active F-LIST page (`0..5`) + cursor to function ID `0..43` |
| `[A]`/`[B]`/`[C]` press handlers | `0x004fb4`–`0x00515b` | 424 B | Guard precedence, `softkey_saved_slot_idx` (`0..2`), `active_function_id` latch, `function_press_dispatch` |
| `[A]`/`[B]`/`[C]` release/hold + `function_grid_page_bounds` + `function_grid_page_table` | `0x005586`–`0x00570b` | 390 B | F-LIST close/rebind (`soft_key_a/b/c`), scope/QMB guards, repeat/multi/final-release trampolines |
| `[CLAR]` press handler | `0x005c40`–`0x005db1` | 370 B | Full `[CLAR]` press guard tree, menu cancel, alignment, VFO/MEM/QMB mode handling, and clarifier toggle |
| Shared stock no-op `rts` | `0x00d012`–`0x00d013` | 2 B | Unused key/event no-op target (all 5 non-press `[CLAR]` events) |
| All 6 × 32-key jump tables | `0x00d23c`–`0x00d583` | 840 B | `key_{press,short_release,long_hold,repeat_hold,multi_press,final_release}_dispatch` tables |
| `inline_switch_dispatch` | `0x02a6aa`–`0x02a6c7` | 30 B | Inline jump-table dispatcher |

## What this simulation tests (**244** permutations)

- **`function_grid_cursor_to_func_id` & `function_grid_page_bounds` (74 vectors):** all 6 pages (`0..5`, plus out-of-range `6`, `255`) and cursor positions, confirming base offsets `[0, 12, 30, 36, 22, 41]` and page end indices `[11, 21, 35, 40, 29, 42]`.
- **`[A]`/`[B]`/`[C]` (`keys 2, 3, 5`) across all 6 dispatchers (120 vectors):** every individual guard and multi-flag precedence order on press (including `[B]`/`[C]` checking `radio_mode_flags` bit 3 while `[A]` does not), F-LIST close on short-release, F-LIST soft-key rebind across all 6 pages with `function_is_valid_for_mode` carry `0`/`1`, and forwarding to `function_*_dispatch(active_function_id)`.
- **`[CLAR]` (`key 4`) across all 6 dispatchers (45 vectors):** proves all 5 non-press events (`short_release`, `long_hold`, `repeat_hold`, `multi_press`, `final_release`) are stock no-ops (`0x00d012`), and verifies every guard, menu-edit cancel, alignment hook, VFO/Memory/QMB mode path, `clarifier_flags` toggle, `softkey_saved_slot_idx = 3`, and `0x00bb36(0x2b)` focus call on press.
- **Out-of-range key codes (`32`, `255`) across all 6 jump tables (12 vectors).**

## Stubbed boundary (NOT proven here)

- **Other 28 key-code case bodies** (`keys 0, 1, 6..31`) outside `[A]`/`[B]`/`[C]`/`[CLAR]` are not linked in this fixture; the six full `key_*_dispatch` functions therefore remain at `stock-binary`.
- **53 external callees** (`function_*_dispatch` bodies, popup/scan/beep/FRAM/VFO/QMB/scope/CW-edit helpers) are stubbed to record ordered call traces and carry/zero returns.
- **Hardware (`bench = 0`):** physical button timing, FRAM persistence of rebound soft keys, and custom `CLAR` remap/page-toggle plugins are not tested here.

## How to run

```bash
# Offline host C behavioral tests (no Yaesu firmware required)
mise run test-c

# Differential H8SX simulation against stock MAIN 01-10
mise -E h8 -E sim run test-key-softkey -- --main /path/to/AH065_M_V0110.bin
```
