# Stock CAT write qualification: 11-07 SSB BFO

**One candidate for preset-editor review, not approval for live writes.**
The [stock profile](../../data/stock-2022-12.toml) pins the decoded SHA-256 for
MAIN `01-10` and PANEL `01-01` from the December 2022 archive. The test checks
both hashes before booting unpatched firmware with factory virtual FRAM.

## Menu key and encoding

The decoded MAIN menu table identifies `11-07` as **SSB BFO**, index `0x62`
(`stock-binary`; `mise run study menus "$MAIN" --id 11-07`). The stock
[`EX` dispatcher](../cat.md) takes the two two-digit fields without the hyphen:
`EX1107;` reads the setting. The [menu-item study](menu-items.md#verified-patch-design-invariants-cpu)
independently identifies the low two bits at MAIN RAM `0xff8d6c` and the AUTO
default. RadioSim checks each single ASCII digit against those bits and the
sideband requested by MAIN from the DSP mock (`cpu`).

| Value | Preference | Set frame | Fresh read reply |
| --- | --- | --- | --- |
| `0` | USB | `EX11070;` | `EX11070;` |
| `1` | LSB | `EX11071;` | `EX11071;` |
| `2` | AUTO | `EX11072;` | `EX11072;` |

## RadioSim results (`cpu`)

- **Accepted sets are silent.** In idle receive with `AI0;`, each valid Set
  produced no bytes during a 500 ms simulated window. The frames in the last
  column above answer a separate Read, not the Set. Silence alone does not
  confirm a write.
- **Rejected sets return `?;`.** Digits `3` through `9`, non-digit `A`, and
  the two-digit payload `00` all returned `?;`. With USB selected beforehand,
  the read-back, backing RAM byte and virtual FRAM contents stayed unchanged.
- **Both changes and restore survived a restart.** The test reads the original
  value (AUTO), sets USB then LSB, and writes the captured value back. It
  verifies each Set with a fresh Read, checks the saved byte at virtual FRAM
  `0x01ec`, then restarts both simulated MCUs retaining FRAM and reads again.
  On the factory 7 MHz VFO, MAIN requested USB for `0` and LSB for `1` and
  `2`. This does not measure audio or RF behavior.

Run the [opt-in verifier](../../sim/tests/verify_ssb_bfo_cat.py) from the study
root with verified decoded files outside the checkout:

```sh
mise exec -- python -m sim.tests.verify_ssb_bfo_cat /path/to/decoded
```

It also runs in [native simulator acceptance](../../.github/workflows/check.yml)
when the private fixture is available, not in the offline default checks.

## Preset-editor handoff

For PE-1 and PE-5, `11-07` is the only candidate this study covers. A client
must distinguish the expected silent Set from a verified change: take a fresh
Read and require the exact key and value. The restore above is a separate Set
of the initial value on a successful test path, not an automatic rollback
when state is uncertain. SSB BFO is a global operating preference; this test
never transmits.

Unknowns include USB serial timing, interrupted writes, busy or unsolicited
traffic, modded builds, physical power-loss persistence, and hardware effects.
The test did not qualify other menu values or generalize stock `EX` behavior
to other keys.
