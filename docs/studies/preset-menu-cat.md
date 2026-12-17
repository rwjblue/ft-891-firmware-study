# Stock CAT menu configuration in RadioSim

The [stock profile](../../data/stock-2022-12.toml) pins the decoded SHA-256
for MAIN `01-10` and PANEL `01-01` from the December 2022 archive. The
[verifier](../../sim/tests/verify_preset_menu_cat.py) checks both fingerprints,
boots both unpatched MCUs with virtual factory FRAM and checks for `AI0;` and
`TX0;` before testing. This is `cpu` evidence, not `bench` evidence.

## Read survey

The stock MAIN [menu table](../../ft891study/panel_ui.py) identifies 159 keys
(`stock-binary`). The survey sends exactly one `EX<mm><ii>;` Read per eligible
key. It never addresses `05-06`, `05-07`, `05-08`, `05-17`, `17-01`, `18-01`,
`18-02`, or `18-03`, even for Reads. All **151 of 151** Reads returned a complete
value frame with the expected key in factory idle receive (`cpu`). This is a
framing result, not evidence of what every value means or whether it can be set.

| Payload shape | Rows |
| --- | ---: |
| One unsigned digit | 73 |
| Two unsigned digits | 31 |
| Three unsigned digits | 28 |
| Four unsigned digits | 9 |
| Sign plus two digits (`05-13`, `12-02`, six EQ level rows) | 8 |
| Sign plus four digits (`08-03`, `08-04`) | 2 |

The CAT reference book 1909-C describes the `EX` layout and per-key parameters
on printed pp. 7–9 (`manual`). The survey confirms the
[registry's width corrections](preset-menu-reads.md#stock-main-01-10-evidence):
`09-05` returned four digits (consistent with the manual's parameter range),
and `13-02` and `15-18` returned two digits. The survey measures the reply shape,
not which widths the Set parser accepts.

The fixed literal `JP0891;` Read returned four uppercase hexadecimal digits
and their full four-digit complement (`cpu`; see the [stock dispatcher study](../cat.md#active-handlers-7-commands)).
The masked low-byte selection maps to the **50 W variant** in the
[stock power table](menu-items.md#verified-patch-design-invariants-cpu). The
sweep uses at most 50 W for non-AM and 40 W for AM in this virtual configuration;
it does not expose the raw jumper value, change jumpers, or exercise other
variants. These are stored power settings, not output measurements.

## Set, read-back, restore

The native suite imports the [production menu values and codecs](../../site/web/preset_menu_values.js)
in Node, not a second catalog. It checks membership against the decoded stock table. The
suite boots both MCUs with virtual factory FRAM once, snapshots that clean idle-RX state,
and restores the snapshot before each row so prior rows cannot leak state. It captures the original with a
fresh Read, sends a Set for a different validated value, and decodes a subsequent
Read to check the requested semantic value. It then restores the saved value and
checks the restored semantic value **and** original wire frame before starting
another case. A silent Set is not counted as success by itself. Wrong type,
out-of-range and off-step probes, as applicable, must return `null` from the
encoder; they are never sent to the simulator.

The integration run passed **151/151 rows**, with **382** verified changes and
restores (`cpu`). It covered discrete alternatives and sampled numeric bounds,
steps, signed values and explicit spacing transitions (including the beacon
interval jump from 240 to 270 seconds). No tested value was rejected or failed to
round-trip in this configuration. This does not sweep every in-range integer. The
[11-07 SSB BFO study](ssb-bfo-cat.md) independently checks that row's RAM,
virtual FRAM, DSP traffic and restart persistence.

Run from the study root with verified decoded images outside the checkout:

```sh
mise exec -- python -m sim.tests.verify_preset_menu_cat /path/to/decoded --survey
mise exec -- python -m sim.tests.verify_preset_menu_cat /path/to/decoded
```

The first command is read-only and does not require Node or the registry. The
second checks both the survey and the production registry, and reports failures
by key. It runs in [native simulator acceptance](../../.github/workflows/check.yml)
only when the private stock fixture is available; the offline checks need neither
image. This tests ordinary stock idle-RX CAT exchange, not dependencies in other
modes, bulk ordering, modded builds, physical USB timing, power-loss persistence
for every menu, accessory behavior, audio or RF. CAT read-back does not establish
the setting's physical effect.
