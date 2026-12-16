# Buffered PANEL relay in modified MAIN builds

[Web Flasher](https://ft891.n1rwj.com/flash.html) includes the buffered
relay automatically when a catalog or custom patch modifies **MAIN**.
MAIN forwards update traffic to and from PANEL. The relay changes no PANEL
or DSP bytes. A stock restore stays stock. A PANEL or DSP change alone
adds nothing to MAIN. No need to reinstall anything just to add the relay.

**Simulator evidence only.** The browser still offers the matched files and
normal separate board steps. It doesn't infer verification capability from
a prepared image, a successful MAIN write, a build code or a map reply.
See [PANEL verification](panel-relay.md) and the open
[short-map investigation](https://github.com/rwjblue/ft-891-firmware-study/issues/215).

## Compare the files, not just the code

The relay is automatic, not a selection. A [build code](build-version-spec.md)
is not a file hash. Keep the private ZIP. Both manifest formats record
`boards.main.panelRelay` (version, SHA-256 of the public patch, source and
evidence) for a build that includes it, alongside the filled identity and
final image digest. Compare **both board hashes** before [continuing a
pair](panel-relay.md#continuing-a-matched-pair). An older manifest without
this field is not evidence about the running radio.

[Source at 6181e39b](https://github.com/rwjblue/ft-891-patches/tree/6181e39bb35fe8e1921e1c1263e499fb6c731498/patches/panel-relay)
→ [original public patch](https://github.com/rwjblue/ft-891-firmware-study/blob/bde85e30/sim/web/patches/panel-relay.patch.json) 0.1, SHA-256
`0494f2401e327fd75b14ab87aa080be7c3f3499f42e469434efc84c8049e611e`.
The source's opt-in note describes the original experiment, not the web
builder. The builder checks the entire document and the stock MAIN hash.
An unavailable or incorrect component, duplicate upload, incompatible
allocation or overlapping write stops preparation. No fixed RAM or FRAM;
the loop uses 516 stack bytes in update mode.

## Run the offline comparison

`ZIP` is the private [December 2022 archive](../data/stock-2022-12.toml).
`COMMUNITY` is an optional local directory with `ft891_voltmeter.patch.json`
and `ft891_bandupdown.patch.json` from the [current 891flash pin](../data/891flash-web.toml).
The check verifies the catalog digests. To verify the bundled patches against
source, follow the [bundle check](build-version-spec.md#publishing-patch-notes-with-a-bundle).

From a checkout with Node tools set up (`mise run setup`):

```sh
mise run build-wasm
mise run firmware-distribution --emit-module
node sim/tests/verify_relay_build.mjs "$ZIP" "$COMMUNITY"
```

The [check](../sim/tests/verify_relay_build.mjs) compares a no-relay control
with actual Web Flasher preparation. Both sides use the same v2 code from
the current distribution, the same CAT date and no suffix. The control
carries that same identity only to isolate the relay delta: the four-byte
hook at `0x26330` and 258-byte body at `0x48000`. Without `COMMUNITY`, the
check covers stock and the MAIN-only mod.

### 2026-12-12 results (v1)

`cpu` evidence, not `bench`. These hashes and totals are from the [original
study revision](https://github.com/rwjblue/ft-891-firmware-study/commit/bde85e30)
with [patches at 467c505b](https://github.com/rwjblue/ft-891-patches/commit/467c505bb2acb07269201b8bb6c10359c330606a)
and the [891flash pin at ba55fc0d](https://github.com/rwjblue/891flash/tree/ba55fc0d837a58267461cd355916c31a8c6f0bba/patches).
The v2 identity changes the MAIN bytes, so don't use the v1 hashes or totals
as expected results for the current check.

| MAIN 01-10 | SHA-256 before → after | Predicted total after |
| --- | --- | --- |
| `data-wide-default` · `0CC-000G00` | `1e7665c526bd0f5748c2e6f97830a66b494ef78913269330fdd4ed093544a462` → `461a56c76bed75d7b327c44465e945db5ec9350c670e219668f7407d6f365b66` | `0x05FF9EC7` |
| Same patch as local upload · `0CC-800000` | `9b04037ba2b86e3639403908e171ca6684b28589350c84d845e076db48d55218` → `e4eeef44305442bd5a05e13ae3d3cd9986079b0f60f9388674f4b28dd3711e4c` | `0x05FF9AB3` |
| [Nine mods](https://ft891.n1rwj.com/flash.html?code=0CC-000QW3) · `0CC-000QW3` | `20523ac5394f6396b2046097cb61d29b2ceac479f6974bf1ced730e87cd10b03` → `655eb5a6f0e606b6989c11697d84d62f45032e1dd5a31c92e603a32fc678bcda` | `0x05EC60AB` |

The link selects a recipe, not frozen files. This comparison uses
`menu-favorites` and `softkey-pages` 0.3, `idle-multi` 0.2 and `bandupdown`
1.1. Both nine-mod builds produce PANEL 01-01 SHA-256
`ef9e825cb614fa82f5bc5c2252efb69812f8afc0422eea7bebe83433ace6de7d`.
DSP 02-05 stays stock. Simulated boots cover stock PANEL and the matched
pair. [Separate H8SX tests](https://github.com/rwjblue/ft-891-patches/blob/6181e39bb35fe8e1921e1c1263e499fb6c731498/patches/panel-relay/test_acceptance.py)
exercise forwarding with a synthetic peer, not a physical loader.

The earlier `c6c66ad1…` → `89cc520c…` experiment had no identity. The
[unshipped selection experiment](https://github.com/rwjblue/ft-891-firmware-study/issues/244#issuecomment-7661157766)
changed the code too. Neither comparison describes this builder or the
currently installed radio.

## Suggested first bench sequence

This is guidance for the first investigation, not an application restriction
or a recommendation to install. Each stage needs a separate decision.

1. **Reconcile the baseline with Robert.** Check private receipts, later
   changes, actual versions and intended mods. Stop if uncertain. Confirm
   normal RX, display, keys and CAT, exact previous MAIN and stock files,
   verified two-pass backup, settings, independent direct MAIN recovery
   tool and [instructions](recovery.md). Check power, USB, exclusive access
   and the correct board-entry procedure. Don't install a control first.
2. **If authorized, MAIN first.** Use the normal guarded MAIN operation.
   Require acknowledgments, [expected total](main-sum.md) and all 393,216
   readback bytes. On uncertainty keep power and USB connected; no reset,
   retry or blind rollback. Once safely idle, return to normal per the manual.
   Cold-start twice and compare RX, controls, favorites, display, CAT and
   power-off. Pause for review before further bench work.
3. **Only if separately approved, ten fresh [map inquiries](panel-relay.md#independent-map-diagnostic).**
   One new page and independent physical PANEL entry per inquiry. No firmware
   needed. Stop before selection, erase, program state, total or memory read.
   Require the full checksummed 117-byte map and all 14 ranges every time.
   Save timing privately and check normal operation between entries. Stop on
   the first anomaly. Even ten consecutive passes do not qualify a PANEL write
   or programming-state readback.
