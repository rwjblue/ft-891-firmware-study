# MAIN `01-10` menu-item side effects & TX power clamping simulation (`menu_items/`)

Differentially tests [`c/menu_items.c`](../../../c/menu_items.c) against **11,718 bytes** of real stock **MAIN `01-10`** machine code executed in GNU H8 simulator (`h8300-elf-run --h8300sx`).

## What is executed (real stock H8SX bytes)

Seven stock slices linked at their original MAIN flash addresses by [`stock.x`](stock.x) and [`stock.s`](stock.s):

- `0x003e1a`–`0x003e61` (**72 B**): `mode_id_is_ssb_stub` (`0x003e1a`), `mode_is_fm_tx_check` (`0x003e4a`), `mode_predicate_3e5e` (`0x003e5e`)
- `0x00c926`–`0x00c9bf` (**154 B**): `cat_tx_power_limit_apply`, `tx_power_limit_clamp`, `tx_power_region_limits` (36 B), `tx_power_default_for_region`, `tx_power_region_defaults` (18 B)
- `0x00fdcc`–`0x0129fd` (**11,314 B**): `menu_scroll_item` (`0x00fdcc`), `menu_edit_step` (`0x00fe20`), and cases `0x0c` (`04-01 KEYER TYPE`), `0x62` (`11-07 SSB BFO`), and `0x84`–`0x89` (`16-01`–`16-06` TX PWR) across `menu_item_increment`, `menu_item_decrement`, `menu_item_is_default`, and `menu_item_reset_default`
- `0x02107a`–`0x02108b` (**18 B**): `cw_keyer_clear_iambic_memory`
- `0x02a6aa`–`0x02a6c7` (**30 B**): `inline_switch_dispatch`
- `0x02bba8`–`0x02bc03` (**92 B**): `tx_power_setting_ptr_for_mode`, `tx_power_clamp_passthrough`, `tx_power_get_effective`
- `0x02bd4c`–`0x02bd71` (**38 B**): `tx_power_cap_10w_for_tuner`

## What permutations are tested (1,224 differential vectors)

Built by [`ft891study/menuitemssim.py`](../../../ft891study/menuitemssim.py) and driven by [`runner.s`](runner.s):

1. **`menu_scroll_item` (32 vectors):** both step directions × boundary/interior menu indices (`0`, `1`, `79`, `158`) × all four cursor rows (`0..3`).
2. **Menu `04-01 KEYER TYPE` (`0x0c`, 32 vectors):** all 8 raw 3-bit values × `{inc, dec, is_default, reset}`, verifying `cw_keyer_clear_iambic_memory` (`0xff2020 &= ~0x06`), bit-field preservation (`0x8f`), `0..5` clamp, and `0x30` default.
3. **Menu `11-07 SSB BFO` (`0x62`, 16 vectors):** all 4 raw 2-bit values × `{inc, dec, is_default, reset}`, verifying bit-field preservation (`0xfc`), `0..2` clamp, and `0x02` (`AUTO`) default.
4. **Menus `16-01`–`16-06` TX PWR (`0x84`–`0x89`, 864 vectors):** all 6 power slots × all 4 `jumper_config_lo` bits `4..3` region variants (`0x00`/`0x08`/`0x10`/`0x18`) × 9 boundary/interior watt values (`0, 5, 10, 20, 25, 40, 50, 99, 100`) × `{inc, dec, is_default, reset}`.
5. **`cat_tx_power_limit_apply` (192 vectors):** band groups `0..5` × effective TX modes `0..7` × all 4 jumper variants.
6. **`tx_power_get_effective` (64 vectors):** normal vs. Service Alignment Mode (`radio_mode_flags` bit 7) × band groups × TX modes `0..7`.
7. **`tx_power_cap_10w_for_tuner` (24 vectors):** ATAS bit 5 × external tuner bit 7 × powers around the 10 W boundary (`0, 5, 9, 10, 11, 100`).

## What is proven vs. stubbed

- **Proven (`cpu`):** all 14 fully covered helper routines/tables (`menu_scroll_item`, `cw_keyer_clear_iambic_memory`, `mode_id_is_ssb_stub`, `mode_is_fm_tx_check`, `mode_predicate_3e5e`, `cat_tx_power_limit_apply`, `tx_power_limit_clamp`, `tx_power_region_limits`, `tx_power_default_for_region`, `tx_power_region_defaults`, `tx_power_setting_ptr_for_mode`, `tx_power_clamp_passthrough`, `tx_power_get_effective`, `tx_power_cap_10w_for_tuner`) plus the exact stock execution of the 8 menu cases across all four 159-way menu dispatchers.
- **Stubbed (`stock-binary`):** 3 external callees (`vfo_load_active`, `vfo_mark_dirty`, `cat_ai_flag_set`) and the remaining 151 menu items inside the four 159-way dispatchers (which stay at `stock-binary`).
- **Not proven (`bench = 0`):** live RF output power, DSP BFO carrier shift, or physical CW paddle feel.

## How to run

```bash
# Full H8SX differential comparison against decoded stock MAIN 01-10:
mise -E h8 -E sim run test-menu-items -- --main /path/to/AH065_M_V0110.bin

# Offline host C + Python harness checks (no firmware required):
mise run test-c
mise run test-python
```
