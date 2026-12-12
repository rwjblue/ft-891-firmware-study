# Why MAIN passed readback but failed the `0x4B` check

**The flasher compared two different quantities.** It used the sum of the
393,216 image bytes. Yaesu's December 2022 updater adds `0x01FE0000` **after**
summing those bytes for its PC display. That calculation predicts the exact
value MAIN returned in [#190](https://github.com/rwjblue/ft-891-firmware-study/issues/190).
The updater uses the same calculation for PANEL. Only MAIN has returned a
measured total here. We don't know how the boot ROM produced it. Browser
writes remain off by default.

## The original MAIN write

`bench` — MAIN 01-10, build `0CC-000QW3` without version embedding, based on
[December 2022 stock](../data/stock-2022-12.toml) decoded SHA-256
`ce63d753f453a4de60cde100afaa1da607779b22af7dbd037187277e506272a3`.
The rebuilt candidate and independent readback had SHA-256
`6d2fea3229ae0a40de47d9501bf3066cc7da503673589259cb24134ffaa2c5bc`.

| Quantity | Value |
| --- | ---: |
| Sum of the candidate, offsets `0..0x05FFFF` inclusive | `0x03F60950` |
| Additional contribution in the PC calculation | `0x01FE0000` |
| Predicted PC value | `0x05F40950` |
| Two independently framed `0x4B` results | `0x05F40950` |

The operator’s original browser log identifies the boot product as
`4C03R5F61653R` and the programming unit as 128 bytes. It does not record
the User MAT bounds or erase blocks. All 3,072 block ACKs and the end-marker
ACK preceded the first result. The browser exited
before readback. The operator's separate comparison in the existing bootloader
state validated 384 one-KiB replies and matched **every byte**. The operator
subsequently confirmed a normal boot. This establishes neither recovery from
an interrupted write nor general patch functionality. No PANEL or DSP write
was part of this observation.

## Same-session MAIN follow-up

`bench` — On 2026-12-12, 15:03:16–15:05:53 local, the hosted browser
with [891flash 7561ec3d](https://github.com/rwjblue/891flash/tree/7561ec3df3d3054d1536df85b50b61e9e4900677)
(`flash.js` SHA-256 `f372136ab6fca7541545219d1c51def1bf4e100d47935bdc1c3eea3ce417e385`)
completed one MAIN 01-10 write. Same stock base and build code, embedding
off, but now `bandupdown` 1.1. The independent nine-mod rebuild matched
candidate SHA-256 `c6c66ad1516b13a9b504e0d85d30119ba56be286199a485317e0a5217970c7f5`.
A build code alone doesn't pin patch revisions.

The map had a two-byte length and 14 blocks. After 3,072 × 128 B,
raw `0x03F60FDE` became expected `0x05F40FDE`. The reported value matched
and **all 393,216 bytes matched within the same browser session**.
This is one verification outcome for [#190](https://github.com/rwjblue/ft-891-firmware-study/issues/190),
not patch functionality, recovery or general qualification. The [PANEL
attempt](panel-relay.md) stopped before selection. DSP was untouched.

## What the MAIN bootloader reports

`bench` — A separate inquiry-only session on the same MAIN unit on
2026-12-12 used [ft891inspect](https://github.com/rwjblue/891flash/tree/5dbf8b22b27dbd7ee9cbe717b54cfd9afbcc11bb/cmd/ft891inspect)
at 19,200 baud, 8-N-2. After sync, all four replies passed framing and
checksum checks:

| Inquiry | Result |
| --- | --- |
| `0x20` device | `4C03R5F61653R` |
| `0x27` programming unit | 128 bytes |
| `0x25` User MAT | One inclusive range, `0x000000..0x05FFFF` (393,216 bytes) |
| `0x26` erase map | Two-byte length field; 14 contiguous blocks: 8 × 4 KiB, 1 × 32 KiB, 5 × 64 KiB |

**Both geometry replies describe exactly 384 KiB.** No additional 128 KiB
is advertised. This rules out a reported 512 KiB User MAT on this unit,
not an internal checksum implementation that behaves differently. The
inspector stopped before selection and sent no erase, programming, sum or
memory-read commands. The totals and readback above are from the original
incident, not this session.

DC remained connected and the supply was on when PGM was moved for this
observation. Successful sync does not qualify that entry sequence. Follow
the [power-off procedure](bench-playbook.md#stage-1--check-programming-entry-and-stock-installation).

## Independent evidence from the updater

`stock-binary` — `YFSW023.exe` in the [fingerprinted factory ZIP](../data/stock-2022-12.toml),
SHA-256 `48cc935b530d6a4c586438fd85ee67e03b84857024e09600e8b47fcbe5079ef9`.
These are **PC virtual addresses**, not radio addresses:

- The transfer routine at `0x48EE48` initializes a 384 KiB buffer, populates it
  and uses the same base for summation and transfer. At `0x48F2ED` it starts
  a zero-based accumulator, processes `0x60000` unsigned bytes one at a time,
  then adds a fixed value at `0x48F303`. The PC-side display consumes that
  result. The addition does not read a tail or enlarge the transfer.
- The completion routine at `0x48EC90` sends `0x4B` and takes bytes 2–5 of the
  seven-byte reply in wire order. The UI paths at `0x4903EA` and `0x49041F`
  use both the local and returned values. Displaying them is not evidence of
  an enforced equality check.

### Does PANEL take the same path?

**Yes, on the PC.** The shared MCU part number is not the evidence for
this. The separate target selections in this specific updater lead to the
same calculation.

`stock-binary` — The setup choices at `0x48FCDC` tie selector values 0 and 1
(field `+0x3CC`) to MAIN and PANEL respectively. The dispatch at `0x48FC69`
sends both through the MCU state machine at `0x49010C`. DSP (3) takes a
separate path. MAIN switches to 57,600 baud and PANEL uses 19,200, but
both call the same transfer routine at `0x490350` and the same completion
routine at `0x49036B`. Inside the transfer routine the target split at
`0x48EEB0` rejoins at `0x48EEC9`, before summation. Neither successful path
can bypass the addition. The two completion messages use the same PC
and radio result fields.

`cpu` — Checked the isolated selector branches and dispatch entries with
synthetic state. Separately ran the bounded x86 checksum loop
`[0x48F2ED, 0x48F309)` in Unicorn
2.1.4, with the input at `EBP - 0x601F8` in a read-only mapping exactly
`0x60000` bytes long. No updater process, OS calls, serial transport or MCU
was involved. The loop ended at the exclusive buffer end in each case:

| Input | Raw sum | Final accumulator |
| --- | ---: | ---: |
| All zero | `0x00000000` | `0x01FE0000` |
| All `0xFF` | `0x05FA0000` | `0x07F80000` |
| Repeating `0..255` | `0x02FD0000` | `0x04FB0000` |
| Stock MAIN 01-10 | `0x040365E8` | `0x060165E8` |
| Stock PANEL 01-01 | `0x056805CC` | `0x076605CC` |
| #190 MAIN candidate | `0x03F60950` | `0x05F40950` |

Both stock decodes matched the [December 2022 fingerprints](../data/stock-2022-12.toml).
PANEL 01-01 decoded SHA-256:
`c1235055ea169461fe3377e0a13b917198ed8f7dc459a7acbd04f66694ca1aef`.
`0x076605CC` is a **prediction for that image**, not a captured PANEL
reply or a constant to match for other builds.

To reproduce the arithmetic offline, keep both inputs outside Git/jj:

```sh
mise exec -- python -m tools.check_main_sum "$FACTORY_ZIP" "$MAIN_IMAGE"
mise exec -- python -m tools.check_main_sum --board PANEL "$FACTORY_ZIP" "$PANEL_IMAGE"
```

[The audit](../tools/check_main_sum.py) checks the ZIP and updater digests,
then reads the count and addend from file offsets `0x8E6F0` and `0x8E705`.
Omit the image to inspect just those parameters. This is a static calculation,
not an emulator or a verifier. It never runs the updater. The synthetic
[regression](../tests/test_main_sum.py) also demonstrates two different images
with identical totals.

## What the radio evidence cannot decide

`manual` — [Renesas REJ09B0413-0200, rev. 2](https://www.renesas.com/en/document/mah/h8sx1658r-group-h8sx1658m-group-hardware-manual),
printed pages 1003, 1008–10, 1071 and 1075–82, 1095–96:

- The [parts list](recovery.md#evidence-for-the-update-paths) points to the 1653R.
  The documented 1653 user area ends at `0x05FFFF`; the 1654 ends at
  `0x07FFFF`. The shared programmer type in table 24.15 concerns a different
  mode, not the SCI boot checksum algorithm.
- `0x20` identifies the supported device and boot product, not the board.
  `0x27` describes programming granularity, not capacity. `0x25` reports
  inclusive user-area bounds. `0x26` reports erase blocks. None of these
  specifies the checksum loop.
- `0x4B` returns a byte total, distinct from the reply's own framing checksum.
  `0x52` reads a specified area. Neither description supplies a padding rule.
  Although `0x01FE0000 = 131072 × 255`, an all-`0xFF` tail follows **only**
  if we first assume an unseeded sum covering exactly 512 KiB. A fixed
  contribution fits equally well. No bytes beyond the image were observed.

`upstream` — A [prior public device reply](https://github.com/fventuri/ft891-internals/blob/156933cc63c55f244a45c2d22953d5cfb19d82d6/PROTOCOL.md#L71-L81)
independently identifies the same product. The
[incident pin](https://github.com/rwjblue/ft-891-firmware-study/blob/2025914878547529bffbe3a0b2edd5bd11d5ea62/data/891flash-web.toml)
identifies the exact browser engine. Its completion check rejected a valid
packet solely because the total differed from the raw image sum.

## Verification and release boundary

The [pinned engine](../data/891flash-web.toml) and patch catalog use the
[same combined-fixes snapshot](https://github.com/rwjblue/891flash/commit/76b91eb7dc97c2391c0c1ac120dbb166cedeeb1a).
The [hosted PANEL exception](panel-relay.md#interim-hosted-policy) does
not qualify long replies through MAIN. The CLI and bundled GUI still
block PANEL writes.
The Web Flasher opens in **Dry Run**, including from shared build links.
Use **Connect & Verify** in normal mode before setup. The [one-attempt
exception](bench-playbook.md#what-survives-a-web-flasher-reload) skips
only that CAT model check. Each write still requires turning off Dry Run
and confirming the target image. An inquiry alone doesn’t require CAT.
Bundle instructions stop at dry run.
Both MCU writers check the full product, 128-byte programming unit, one
inclusive `0..0x05FFFF` area and, except on the hosted PANEL path, the
14 documented erase blocks before selection, including on dry runs.
Even a well-framed 512 KiB report is a stop, not a new transfer length.
Neither MCU identity nor the normal-mode CAT model check distinguishes
one FT-891 from another, or MAIN from PANEL. Check the physical connection.

MAIN requires **one expected total plus full readback**. The experimental
hosted PANEL path requires **that calculation without byte readback**. Use
Yaesu's PC calculation, not a choice between raw and adjusted totals.
Check every programming ACK, including the end marker, and validate the
reply framing and checksum. A missing ACK or invalid reply stops immediately.
On MAIN a well-framed but unexpected total still permits the bounded comparison
in the same session. Any mismatch or failed read blocks success. No retry.
DSP uses a different protocol and neither MCU check applies.

The [JS](https://github.com/rwjblue/891flash/blob/76b91eb7dc97c2391c0c1ac120dbb166cedeeb1a/cmd/891flash/safety.test.mjs)
and [Go](https://github.com/rwjblue/891flash/blob/76b91eb7dc97c2391c0c1ac120dbb166cedeeb1a/cmd/ft891flash/verify_test.go)
regressions reproduce the #190 and predicted stock PANEL totals using
synthetic data. For MAIN both writers compare all 393,216 bytes and reject a raw-only
total, an off-by-one total and compensating byte changes that preserve the
sum. These tests do not qualify hardware.

### Next bench checks

1. The geometry check is complete for this MAIN unit. The boot ROM's
   calculation remains unknown. Do not probe undocumented addresses or
   reflash a healthy radio to test a hypothesis.
2. Use the [next checks](panel-relay.md#next-checks) for full PANEL
   verification research, separate from a hosted update. PANEL's actual
   `0x4B` reply and `0x52` readback through the [MAIN relay](recovery.md#why-main-and-panel-differ)
   are still unmeasured. Save the local diagnostic report
   separately from the earlier backup ZIP and review it before sharing.
