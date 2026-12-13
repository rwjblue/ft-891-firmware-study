# Why PANEL short replies work but the erase map can stop

**The experimental hosted browser uses short replies for PANEL.** This is
a change in verification policy, not a relay fix. An operator [reported a
successful MAIN + PANEL installation](bench-2026-12-12.md), not a full
readback, measured checksum or proof of which relay was running.
A native inquiry received a correct prefix, not a complete map. A rate
mismatch can produce that symptom in MAIN's actual polling code. Neither a
fixed 32-byte limit nor the physical cause has been established. Full
verification and physical qualification remain open in
[#215](https://github.com/rwjblue/ft-891-firmware-study/issues/215).

New modified MAIN builds include the [buffered relay](panel-relay-build.md).
This changes the image, not the evidence for any running radio.

## Interim hosted policy

Writes are off by default. The [pinned browser engine](../data/891flash-web.toml)
uses distinct PANEL contracts. The short dry run and compatibility write check
sync, the exact product, the 128-byte unit and the complete checksummed
`25` reply (one User MAT, `0..0x05ffff`). Neither requests the erase map
(`26`) or reads memory (`52`). The longest reply is 18 bytes. No retry
or fallback after a failed inquiry. A dry run stops before selection.
Use fresh physical entry for every attempt, including after a dry run.

A write binds the PANEL digest to the exact 393,216-byte snapshot, checks
its vector, uses 19,200 throughout and requires the status polls and all
ACKs, including the end marker. Success requires a valid seven-byte `4B`
reply with the [Yaesu PC total](main-sum.md). A matching sum can miss
compensating errors. Diagnostics distinguish short inquiries, checksum and
MAIN checksum plus full readback. No map or byte comparison is inferred.
The bundled app and CLI still block PANEL writes; their inquiry-only dry
runs retain map diagnostics. The bench kit stays offline for paired stages.

### Which check runs?

The [host contract](https://github.com/rwjblue/ft-891-patches/issues/83)
is decided once on the open PANEL connection, before selection. **No
production identity or loader profile is qualified.** The engine sends no
recognition command. Stock MAIN and buffered `panel-relay` 0.1 are transparent;
no witness means *absent*, not “detected stock”.

| Current operation | Policy |
| --- | --- |
| Ordinary job, no witness: stock, supported legacy or automatic relay 0.1 | Short inquiries and expected checksum. This includes stock → stock, PANEL alone and paired updates after MAIN. |
| Separately requested full-only fixture trial without proof | Stop before selection. Not an option on the public page. |
| Fresh positive matching exactly one qualified profile | **Require map + checksum + full comparison**, even for stock PANEL. Synthetic tests only. |
| Error, stale or conflicting proof, unknown profile or read size | Stop. Never interpret a failed check as absence or negotiate a smaller read. |

The profile binds the recognition scheme, MAIN implementation and exact
composition, loader and one read size. A witness belongs to one open
connection and attempt. No positive is saved or inferred from a planned
file, digest, build code, `VS;`, map, UI badge, CAT check or its omission.
MAIN-first installation or restoration changes which bytes *might* run
next; neither proves the next boot. Automatic inclusion in modified MAIN
changes no PANEL bytes and adds no board or verification restrictions.
Changing ports or reloading loses per-tab progress,
not the persistent uncertain-write stop. Don't use a new tab to turn a
failed full job into an ordinary compatibility job. A new connection,
radio, boot or target needs a new decision. Loss of ownership, unexpected
input, disconnect or uncertainty stops the operation.

The [staged writer](https://github.com/rwjblue/891flash/blob/76b91eb7dc97c2391c0c1ac120dbb166cedeeb1a/cmd/891flash/web/src/flash.js)
checks its **own** complete map, then selection/configuration ACKs, the
19,200 baud echo without reopening, erase, three status frames, transfer
setup, 3,072 addressed block ACKs and the end ACK. It requires the exact
adjusted total before reading. Every read checks marker, requested count,
frame checksum and contents within one three-second reply budget. No
second attempt. Success requires all 393,216 bytes and clean termination,
not just a matching sum. A late failure keeps the recovery stop across
reload. MAIN still checks every byte; DSP is unchanged.

**Offline reproduction.** At the pin, run `node --test cmd/891flash/*.test.mjs`.
[The synthetic peer](https://github.com/rwjblue/891flash/blob/76b91eb7dc97c2391c0c1ac120dbb166cedeeb1a/cmd/891flash/panel-full.test.mjs)
uses the same writer with an in-memory witness and qualification fixture.
On 2026-12-12 a separate Chromium loopback run with a synthetic port and
December 2022 stock PANEL matched the predicted `0x076605cc` and all bytes
at 16, 128 and 1,024 per read in separate sessions. With no witness, the
same image used short checks only. Bad geometry stopped before selection;
a same-sum byte swap, final-byte mismatch and disconnect during close
retained the recovery stop. This is host behavior, not loader evidence.

Before any automatic rollout, review a current-session MAIN-local witness,
repeat the independent map checks and separately authorize a supervised
fixture trial. Require the exact loader, relay and composition, recovery
readiness, measured total, verified status states and complete same-session
comparison at the fixed size. Record failures too. Never erase merely to
test reads. No trial switch, URL option or live qualification here.

### Independent map diagnostic

**One attempt per fresh physical entry; stop before selection.** For a
separately approved inquiry, identify the Enhanced port first. Open a new
[Web Flasher page](https://ft891.n1rwj.com/flash.html?target=panel), select
PANEL and follow its setup from power off. Leave Dry Run checked but **do
not run it**. Select the port, expand **Read-only PANEL map diagnostic**
and choose **Check PANEL map only**. No image or mod selection required.
The page retires the attempt on success or failure. A reload isn't a reset
of the loader; the browser cannot prove physical entry or board identity.

After sync (only initial zeros may repeat), the only requests are product,
unit, User MAT and map (`20 27 25 26`). Require the same short checks plus
117/117 bytes within one 500 ms map budget, two length bytes, checksum and
all 14 exact inclusive ranges (8 × 4 KiB, 1 × 32 KiB, 5 × 64 KiB). Save
the MCU diagnostics privately, including partial count, first/last host
consumption times and elapsed ms. Host times aren't wire timings. Stop on
any anomaly, don't retry or switch tools in place. Even a pass says nothing
about the running relay, programming-state reads or the image total.

The pinned [`ft891inspect`](https://github.com/rwjblue/891flash/tree/76b91eb7dc97c2391c0c1ac120dbb166cedeeb1a/cmd/ft891inspect)
CLI is independent of the website and writer. Once built it needs no
network. `ft891inspect PORT` needs a fresh MCU entry and a port, **not**
an image. It checks the product, unit, User MAT and complete `26` frame,
including length, checksum, count and all 14 ranges. It cannot select,
erase, program, check the image total or compare flash bytes. A partial
map is a failed inquiry. Never continue that session with another tool.

To exercise this diagnostic offline **without a port**, run
`go test ./cmd/ft891inspect ./internal/bootinfo` in the pinned 891flash
checkout with dependencies cached. These use synthetic replies, including
truncated maps. Neither test qualifies the physical relay.

For the browser regression use a disposable Chromium profile and clean
loopback origin. Run `mise run fetch-web-flasher` once (or use
`--from-local ../891flash` at the pin), serve only `sim/web` on
`127.0.0.1` and open `/flash.html` there. Run
`agent-browser --session "$SESSION" eval --stdin < tests/panel_map_browser.js`
in that session. Fresh frames substitute a synthetic port before any click.
Check short dry run, complete, partial, invalid range, mixed assets and
contended lock. No serial devices or firmware required.

### Continuing a matched pair

After reload, reselect the same files and check **both** SHA-256 hashes
against the saved pair and completed MAIN record. If they match, select
PANEL directly. Progress is per tab; don’t rewrite a matching MAIN. Keep
the [backup, physical entry and erase checks](bench-playbook.md#stage-1--check-programming-entry-and-stock-installation).
[Skipping the normal-mode CAT check](bench-playbook.md#what-survives-a-web-flasher-reload)
doesn’t establish which radio is connected.
Stop on any discrepancy or [uncertain write](recovery.md#if-programming-fails).

The [current link](https://ft891.n1rwj.com/flash.html?code=0CC-000QW3&target=panel)
selects the mods and PANEL, **not** the historical images. The website now
includes identity in every patched MAIN, even for old links with `embed=0`.
A matching code or PANEL hash does not make that MAIN interchangeable
with the [verified MAIN](main-sum.md#same-session-main-follow-up). Don’t
reflash just for a label.

**Historical reproduction (offline only).** `stock-binary` — Use the
[builder and catalog at c2b0734](https://github.com/rwjblue/ft-891-firmware-study/tree/c2b07344864539d213966020c3c8f00a793c2197/sim/web)
with the December 2022 stock inputs and all nine digest-checked files for
`0CC-000QW3`. That revision supported preparation without identity.
Use its original non-embedded recipe, not the current website or a live
writer. With `bandupdown` 1.1, MAIN SHA-256 must be
`c6c66ad1516b13a9b504e0d85d30119ba56be286199a485317e0a5217970c7f5`
and PANEL must match the uninstalled candidate below. In particular, the
pair used these earlier files:

- [idle-multi 0.1](https://raw.githubusercontent.com/rwjblue/ft-891-firmware-study/c2b07344864539d213966020c3c8f00a793c2197/sim/web/patches/idle-multi.patch.json) · SHA-256 `5e7769b3221f543052f593abd91840af188fb36dd477c065def1c2004c151632`
- [softkey-pages 0.1](https://raw.githubusercontent.com/rwjblue/ft-891-firmware-study/c2b07344864539d213966020c3c8f00a793c2197/sim/web/patches/softkey-pages.patch.json) · SHA-256 `7e9b167fc18bc4ff858590c82f69c3685487a8de03173767ca1a723af88d3f10`

The expected PANEL total is a prediction only.

## Two observations, not two byte counts

`bench` — 2026-12-12, [December 2022 images](../data/stock-2022-12.toml).
MAIN 01-10 decoded SHA-256
`ce63d753f453a4de60cde100afaa1da607779b22af7dbd037187277e506272a3`,
PANEL 01-01 decoded SHA-256
`c1235055ea169461fe3377e0a13b917198ed8f7dc459a7acbd04f66694ca1aef`.
MAIN was running the [verified follow-up build](main-sum.md#same-session-main-follow-up),
not stock. PANEL was still stock and DSP was untouched.

- At 15:09:42 local, the hosted [browser engine](https://github.com/rwjblue/891flash/tree/7561ec3df3d3054d1536df85b50b61e9e4900677)
synced at 19,200 and got the expected MCU product, 128-byte unit and one
inclusive User MAT `0..0x5ffff`. It stopped at the map (500 ms budget,
758 ms total), **before selection, erase or programming**. It didn't record
a byte count. The uninstalled PANEL candidate SHA-256 was
`ef9e825cb614fa82f5bc5c2252efb69812f8afc0422eea7bebe83433ace6de7d`.
Its raw sum is `0x0566CA93`; `0x0764CA93` is a prediction, not a measurement.
- After fresh PANEL entry (amber), a native 19,200 8N2 inquiry got no
answer to one initial zero. In that same powered session a repeated-zero
start synced. All three short inquiries succeeded. The map declared 113
body bytes with a two-byte length, **117 bytes on the wire**. At 21.19 ms
one host read returned exactly the expected first 32 bytes. No further
bytes arrived through three seconds. No selection or write commands.
This was not a capture of the inter-board wire.

`4C03R5F61653R` identifies a boot product, **not a board or individual
radio**. The physical entry and cabling matter. Never select MAIN as a
workaround for a PANEL stop. No PANEL sum, readback or
firmware transfer was observed during these inquiries. Increasing a host timeout cannot recreate
bytes already dropped upstream.

## What the three implementations require

| MCU path | Yaesu December 2022 PC updater | Franco's CLI and browser | Our CLI and browser |
| --- | --- | --- | --- |
| Host framing | 8N2; PANEL 19,200 throughout | 8N2; PANEL 19,200 | Same; initial sync only may repeat zero |
| Normal queries after sync | Device `20` (18 bytes), unit `27` (5) | Same | Also area `25` (12), erase map `26` (117 here), before selections |
| Longest normal inbound frame | 18 bytes | 18 bytes | 117 before selection; 1,030 per 1,024-byte comparison after writing |
| Programming | 134 out, 1 back per 128 data bytes | Same | Same, all ACKs including end mandatory |
| Completion `4B` | Seven-byte reply; checks packet sum and displays both totals | Reports a field, doesn't compare to image | Checks framing, packet sum and one expected image total; discrepancy cannot pass |
| Byte comparison `52` | None found on this path | None | All 393,216 bytes in-session, even after a well-framed sum discrepancy |
| PANEL today | Not tested here | Upstream reports hardware success | CLI and bundled app: inquiries only. Hosted exception: [short replies](#interim-hosted-policy) |

Commands in this table are hexadecimal; lengths include framing. Our write
column describes MAIN and the [previous PANEL implementation](https://github.com/rwjblue/891flash/tree/7561ec3df3d3054d1536df85b50b61e9e4900677),
not the hosted PANEL exception above. Full-map diagnostics still require
every geometry check. No fallback geometry, retry or alternate success
criterion. The `mapReply` fields count bytes consumed
by the host and, once known, declared frame size. First/last and elapsed ms
are host timings, not USB packet sizes. A missing checksum is a failure.

`upstream` — Compared [Go](https://github.com/fventuri/891flash/blob/905eaa63221fe1b83de5351c00ee36b1e23c5d14/cmd/ft891flash/main.go)
and [JS](https://github.com/fventuri/891flash/blob/905eaa63221fe1b83de5351c00ee36b1e23c5d14/cmd/891flash/web/src/flash.js)
at `905eaa63` and [v1.1.0](https://github.com/fventuri/891flash/tree/80c6c2838abe86ac4e0b9ad85d46b2265f705943)
(tag object `7a24189a`). The MCU paths are unchanged between those revisions.
Neither requests `25`, `26` or `52`. They check the four-character device
prefix and programming unit and treat the completion field as an address.
Franco's [hardware report](https://github.com/fventuri/ft891-internals/blob/156933cc63c55f244a45c2d22953d5cfb19d82d6/README.md#L78-L105)
includes a version change and completion **sum**, not a long inbound read.
Success there is entirely compatible with failure here.

### What YFSW023.exe actually does

`stock-binary` — Static inspection of the [fingerprinted updater](main-sum.md#independent-evidence-from-the-updater)
(`48cc935b530d6a4c586438fd85ee67e03b84857024e09600e8b47fcbe5079ef9`).
PC virtual addresses below. Follow the success transitions through the jump
table at `0x49013a`, not the numerical order of the helper functions. Resolve
send arguments through the data pointers; a literal opcode search isn't a
protocol trace. No updater execution or device I/O.

1. `0x48ddcc` sets 8 data bits, no parity and two stops. `0x48de30` starts
   at 19,200; the MAIN sync search has 9,600/4,800/2,400 settings while all
   three PANEL slots specify 19,200. The zero loop uses a 20 ms timer and
   up to 20 attempts per pass. A received zero exits the search. `55` has a
   1 s timer and a 100 ms sleep **after** sending, then an `E6` check.
   Both open-source paths instead wait 100 ms **before** `55`.
2. State 0 goes to 2, then 1, then 3. `0x48e3ec` sends `20` and checks
   the prefix; `0x48e2f8` sends `27` and checks 128. Both use packet-sum
   checks (`0x48fb0c`), 10 ms before sending, 2 ms after and 500 ms waits.
   These routines contain retry branches. They do not query either geometry
   frame. `0x490a24` bounds receive storage at 2,048 bytes, not 32; the
   wait helper at `0x48fb94` tests a minimum received count, not equality.
3. `10` device, `11` clock mode, `3F` rate/configuration (7, 4 and 10
   bytes out). `0x48e6b4` selects distinct rate tables. `0x48e7e8` closes,
   waits 50 ms, changes the setting, reopens, waits 50 ms, then exchanges
   `06`. MAIN programs at 57,600; PANEL still uses 19,200.
4. `40` enters erase/programming (5 s ACK wait here and upstream, 15 s
   in our writers). Then `4F` twice, `4C`, `4D`, `4F`, `43`. Status uses
   five bytes; the other normal replies are ACKs. `0x48f34d` onward sends
   `50` data frames, then a six-byte end frame. The PC polls output drain
   with 1 ms sleeps and requests one-byte replies with 10 s waits. A data
   wait failure can advance the loop at `0x48f5aa`; this isn't evidence of
   a mandatory positive ACK for every block.
5. `0x48ec90` requests `4B` (500 ms), checks the seven-byte packet sum and
   extracts the total. The success path displays it alongside the adjusted
   [PC total](main-sum.md). No equality gate or `52` transfer found between
   programming and success. The timers are program settings, not measured
   wire delays. DSP uses another path.

## Why direction matters

`stock-binary` — Rebuilt all nine digest-checked mods from `0CC-000QW3`,
embedding off, `bandupdown` 1.1. Both candidate hashes matched. Of 4,876
changed MAIN bytes, **none** fall in `[0x26310,0x26484)`, the relay and
both initializers. This doesn't exclude indirect effects elsewhere.

The [MAIN map](../data/map/MAIN-01-10/panel-link.tsv) shows two independent
serial links. `0x26410` and `0x2644a` configure SCI5 (PANEL) and SCI4
(host) for polled 8N2, `BRR=0x23`, `SCR=0x30`. At the simulator's nominal
22.1184 MHz peripheral clock, `PCLK / (32 × 36)` gives 19,200. Between
power-button and scheduler/watchdog service calls, MAIN polls the host
first, then PANEL. It reads one byte, clears receive-full, holds that byte
and waits for the opposite transmit data register to empty. While waiting
at `0x26376` or `0x263cc`, it **does not drain either receiver**. No packet
parser, byte counter, 32-byte buffer or software queue appears in this loop.
Overrun, framing or parity error on either side branches to `0x263e8`,
which starts tone handling, sets port H bit 5 and stays in a service loop
without resuming forwarding. A tone alone would not identify the error.

`manual` — [Renesas REJ09B0413-0200](https://www.renesas.com/en/document/mah/h8sx1658r-group-h8sx1658m-group-hardware-manual),
pp. 786, 815–818, 1037. The SCI checks the first stop bit even in two-stop
mode. An unread receive register at the next completion causes overrun.
The SCI boot description specifies one stop; it doesn't measure this
PANEL's actual transmit cadence or inter-character gaps.

- Host → MAIN → PANEL: two host stop bits allow 11 bit times per byte,
  matching MAIN's output. A 134-byte frame takes about 77 ms on each link;
  forwarding overlaps. Only one ACK comes back.
- PANEL → MAIN → host: if PANEL sends continuously at 8N1, it supplies a
  byte every 521 µs while MAIN takes 573 µs to send one. At the same baud
  the queue grows by about one character per eleven arrivals. Short frames
  can fit. Pausing the **host** between commands cannot slow the middle of
  a reply. Changing just the PC to 8N1 risks overrun in the other direction.

## The timing experiment

`cpu` — Run after [decoding stock](sources.md#decoding-local-main-panel-and-dsp-images):

```sh
mise exec -- python -m sim.tests.verify_panel_bridge "$DECODED"
# Optional second pass on the exact private MAIN follow-up rebuild:
mise exec -- python -m sim.tests.verify_panel_bridge "$DECODED" --candidate "$REBUILD"
```

[The test](../sim/tests/verify_panel_bridge.py) boots MAIN with a silent
synthetic peer, checks both UART configurations and restores that state per
burst. [The fixture](../sim/tests/panel_bridge_timing.c) runs real H8SX
instructions but replaces the normal slice-level SCI service (queued RX,
immediate TX readiness) with single-register receive, a transmit holding
register and a shifter. It checks every forwarded byte, models overrun on
an occupied RDR, and checks execution of the common error path. The normal
512-byte simulator FIFO is drained, not used as a wire limit.

At 36 simulated instructions per 1/16 bit, vary when TDRE returns from
frame end to one or two bits early. Results were identical on stock and the
exact rebuild. Numbers are bytes forwarded, not bytes observed on hardware:

| Incoming spacing, in bits | Map (117) | Read (1,030) |
| --- | ---: | ---: |
| 10 | 32 / 33 / 34 | 32 / 33 / 34 |
| 10.5 | 65 / 67 / 69 | 65 / 67 / 69 |
| 10.875 | 117 | 262 / 270 / 278 |
| 11 | 117 | 1,030 |

At 10 bits the 18-byte device reply and a sender stopping after 32 bytes
both passed intact without overrun. Sustained input instead took the error
path; in the end-of-frame case overrun occurred on arrival 34. In reverse,
134 host bytes passed at 11 bits but stalled at 32–34 at 10. A hypothetical
10-bit output shifter passed the full map and long read at 10-bit input.
This last case changes **only the test model**, not MAIN or host settings.

The experiment freezes timer interrupts during bursts. It is not cycle
accurate and doesn't emulate boot ROM, flash, line sampling, oscillator
error, USB or the driver. Physical framing faults, a boot ROM stopping
transmission, selection-dependent behavior and a CP210x/OS delivery problem
remain possible. Native and web share that lower stack. A single host read
is not a USB packet trace. MAIN's successful long reads make a universal
host cap unlikely but used another baud and no relay.

## Can we keep full verification?

`manual` — pp. 1073–76, 1082, 1087–88, 1095. `52` requests an address and
byte count. The reply adds six bytes. No 128-byte *read* minimum is stated;
128 is the **programming** unit. Small reads are protocol candidates, not
confirmed support on this boot ROM. They are programming-state commands,
**not** a way to probe safely before erase.

Offline host experiments varied only the comparison size and synthetic
fixtures in local copies of the pinned JS and Go verifiers. All sizes below
covered `0..0x5ffff` exactly, requiring the adjusted total and comparing
every byte. Bad count, truncation, rejection, bad packet checksum, wrong
total and compensating changes in the last block all failed. This is not a
new selectable write mode. Wire minima include 12 request bytes per read
at 19,200 8N2, excluding turnaround, relay latency and host scheduling.

| Data per read | Reply | Requests | Minimum seconds | 10-bit input model |
| ---: | ---: | ---: | ---: | --- |
| 12 | 18 | 32,768 | 563.2 | passes |
| 16 | 22 | 24,576 | 478.7 | passes |
| 24 | 30 | 16,384 | 394.2 | passes |
| 128 | 134 | 3,072 | 257.0 | stalls |
| 1,024 | 1,030 | 384 | 229.2 | stalls |

**The map is a separate blocker.** `26` has no documented offset, page or
count selector. The manual's width descriptions disagree; the host already
accepts bounded length widths and requires the complete count, checksum and
14 exact ranges. Neither a short `52` nor an inferred map from `25` replaces
this. Splitting host reads is not splitting the device's response.

## Next checks

1. **Fresh inquiries only.** Follow [power and entry precautions](bench-playbook.md#stage-1--check-programming-entry-and-stock-installation).
   Leave MAIN as-is. Record the installed build, host/driver and physical
   target. Use the [independent diagnostic](#independent-map-diagnostic)
   once per fresh amber entry, not the hosted short check. Record map bytes,
   expected size, first/last/elapsed ms and any tone or LED change. Stop on
   any anomaly; don't send a follow-up command in a failed session. Keep
   reports private. Never reflash just to run this test.
2. **Separate sender, relay and host.** If qualified passive capture is
   available, compare PANEL TX, MAIN host TX and host delivery: baud,
   stop spacing, gaps and total characters. Full PANEL output but partial
   MAIN output localizes the loss; full MAIN output shifts attention to USB
   and driver buffering. A short PANEL output implicates the sender or
   state. A separate fresh run on another host can narrow driver effects.
3. **First design to investigate:** the manual's command order puts geometry
   after device and clock selection and lists rate setup before those
   inquiries. The existing dry run deliberately makes **no selections**.
   A separately reviewed diagnostic on a test fixture could check whether
   that state changes reply pacing, stopping strictly before `40`. Keep all
   checks before erase. No such mode is enabled here. If complete maps prove
   repeatable, test 12-byte reads first on a qualified loader fixture: 18
   reply bytes have short-query precedent, not a guaranteed limit. Require
   every requested range exactly once, validated framing, checksum, total
   and full same-session comparison. Allow for thousands of round trips.
4. **If the relay outruns its output:** investigate a buffered MAIN bridge
   rather than dropping the map check. At ideal 10→11 timing the last
   arrival leaves about 11 bytes queued for the map and 94 for a 1,030-byte
   response, before adding jitter margin. A nonblocking queue plus shorter
   reads preserves 8N2 and both checks but requires a separately qualified
   MAIN change, RAM/stack audit and a known rollback path. Matching output
   framing instead needs receiver compatibility and clock-margin tests.
   Neither is a host-only fix. Copying the shorter vendor path would lose
   independent geometry and byte verification; that would be a change of
   safety policy, not a fix. The hosted exception does not qualify that
   path or lift the general block.
