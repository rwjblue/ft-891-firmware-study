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

`11-07` is the only setting this study covers. The generic
[Menu review and application flow](../configuration-presets-v2.md#review-and-apply-menu-settings)
uses a fresh baseline and idle-receive checks, checks the silent Set window,
and requires two fresh Read replies separated by a distinct query. Silence
is never success. A wire failure after the Set leaves the target uncertain;
there is no retry or automatic rollback. SSB BFO is a global operating
preference; neither this study nor the browser tests transmit.

An exact Set echo is byte-identical to a Read reply. The simulated 500 ms
observation window and separate queries help reject an echo, trailing bytes,
or other unexpected traffic in the tested exchanges; they do not establish
a physical timing bound or prove reply origin. The CAT ID does not prove
that the installed handler is stock. No on-radio result is claimed here.

## Operator bench checklist

Use a separately authorized receive-only bench session. Keep any captures or
other private radio settings out of this checkout.

- [ ] Start from a known unmodified stock MAIN `01-10` and PANEL `01-01`.
  Establish firmware provenance separately from reported versions. Use the
  Enhanced USB CAT port in normal operating mode (PGM right), close other CAT
  clients, disable Auto Information and TX Watch, and do not transmit.
- [ ] Read Menu **11-07 SSB BFO** using **Read setting** and independently
  check the stored option on the front panel after disconnecting. Record the
  original option (`USB`, `LSB`, or `AUTO`), not the effective sideband.
- [ ] With USB disconnected, set just `11-07` to a different option using the
  front-panel Menu, save it, and exit Menu. Reconnect and make a fresh CAT
  read. Check that it reports exactly the saved option. Disconnect and
  power-cycle normally; verify the same option on the panel and by fresh CAT
  read. Do not power-cycle while anything may still be writing.
- [ ] Disconnect, deliberately restore the original option from the panel,
  and save it. Verify the restore both ways and again after another normal
  power cycle. Restore any CAT settings adjusted for the test after disconnecting.
- [ ] Before claiming on-radio verification, qualify the
  actual Enhanced USB transport and stock build: measure Set silence,
  ordering, echo/late or extra bytes, and request/response timing on the
  intended host/baud combinations. Verify behavior with TX Watch, busy or
  unsolicited traffic, and interruption/disconnect; identify when the state
  or save is unknowable. Confirm with independent front-panel reads that a
  CAT change and deliberate restore persist across power cycles. Report
  what conditions the client can verify and which still need operator control.

Manual change and restore check the setting and its persistence, not CAT Set
timing or the safety of a browser write. This checklist has not been run on
hardware for this feature; other menu values remain unqualified.
