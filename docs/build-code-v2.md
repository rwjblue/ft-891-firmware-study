# FT-891 build code v2

This specification replaces the unused four-toggle format. A v2 code
identifies an immutable firmware distribution, an exact selection of its
independent choices and the presence of custom uploads. The same recipe
has the same ten characters regardless of build date. Changes published on
the same day can have different revisions. Keep actual build dates in the
[manifest and CAT reply](build-version-spec.md), not the code.

**Rollout:** the Web Flasher writes v2 starting with distribution 2. The
site reads v1 and v2, and rejects the removed experimental format. Keep
v1 readable indefinitely. The examples below are conformance vectors, not
issued distributions.

## Wire format

Use exactly ten characters of `0123456789ABCDEFGHJKMNPQRSTVWXYZ`, with
values 0 through 31 in that order. Normalize case and the same Crockford
aliases as v1 on input. Reject punctuation, extra characters and malformed
suffixes. The optional `+SSSS` follows the word and is outside the checksum.

| Field | Bits | Meaning |
| --- | ---: | --- |
| Distribution | 11 | Revision minus one, for revisions 1 through 2,048 |
| Custom | 1 | At least one uploaded patch; not its identity or contents |
| Base | 2 | 00 Stock, 01 Recommended, 10 alternative Recommended, 11 reserved for a future format |
| Rank | 29 | Set of differences from the base |
| Markers | 2 | High bits of characters 4 and 5, both set |
| Check | 5 | Character 10 checks the preceding nine |

Pack the first four fields most significant bit first into characters 1–9,
skipping the two marker bits. Use exact integer arithmetic, not JavaScript
32-bit shifts. The 43 data bits fit as follows (one-based character numbers,
bit 0 is the least significant bit of each field):

```text
1     2     3     4     5     6     7     8     9     10
DDDDD DDDDD DCPPR 1RRRR 1RRRR RRRRR RRRRR RRRRR RRRRR KKKKK
```

D is the distribution field, C custom, P base, R rank and K the check.
Compute the check in GF(32), modulo `x^5 + x^2 + 1`. Start with `s = 0`.
For each of the first nine digits set `s = x·s XOR digit`. Append `x·s`.
Multiplication by x doubles the value, then XORs it with 37 if the doubled
value is at least 32. Processing all ten digits must give zero.

## Reader requirements

1. Separate the suffix and dispatch by [shape](build-version-spec.md). Do
   not strip separators. Reject either missing marker or a nonzero check
   before looking up a distribution. Never repair a failed check.
2. Extract the data fields, skipping both markers. Reject base 3 as an
   unsupported format. Look up revision D + 1. Report missing history
   separately from corrupt input; never substitute the current catalog.
3. Recover the ranked set as specified below. Reject unavailable bases,
   impossible ranks, conflicts and noncanonical selections. Expand the
   historical dependencies, not the current ones. A custom flag cannot
   recover the names or contents of uploaded files.
4. Compare that selection with today's catalog separately. Automatic transfer
   requires the current distribution and an exact, compatible selection.
   An older distribution remains readable even when its recipe cannot be
   transferred. Only the explicitly labeled simulator action may preview a
   subset of a transferable recipe. The simulator accepts named selections,
   not build codes directly.

## Transcription guarantees

Characters 4 and 5 are both in `GHJKMNPQRSTVWXYZ`. After any one deletion,
the fourth digit is still in that set. A v1 shorthand payload starts in
`0123456789ABCDEF` instead. Replacing the fourth digit with a hyphen also
leaves an impossible v1 payload. This depends on rejecting all v1 payloads
with bit 29 set. Stale experimental readers can still misread a damaged word.

The ten positional weights are distinct and nonzero. One changed symbol or
any swap of unequal symbols changes the check. This doesn't protect v1,
detect every multiple error or authenticate firmware.

## Conformance vectors

For synthetic distribution 49, use independent choices A, B, C, D, E in
that order. Stock is empty, Recommended is ABDE, alternative is AE. All
subsets are legal. These names stand for sets, not click sequences.

| Selection | Custom | Base | Differences | Rank | Word |
| --- | --- | --- | --- | ---: | --- |
| ABDE | No | Recommended | none | 0 | `0R2GG0000F` |
| AE | No | Alternative | none | 0 | `0R4GG0000R` |
| A | No | Stock | A | 1 | `0R0GG00010` |
| ACDE | Yes | Recommended | BC | 8 | `0RAGG0008E` |

ACDE removes B and adds C. It ties with the alternative at distance two,
so Recommended wins. A ties with the alternative at distance one; Stock
wins. Reject `0R6GG0000N` (reserved base) and `0R0GG00106` (rank 32 for
five choices) even though their check symbols are correct.

## Why 11 bits for publication history?

| Revision bits | Publications | Years at three per week | Rank bits | Guaranteed differences at 40 / 50 / 64 / 100 choices |
| ---: | ---: | ---: | ---: | --- |
| 10 | 1,024 | 6.6 | 30 | 9 / 8 / 7 / 5 |
| 11 | 2,048 | 13.1 | 29 | 9 / 7 / 6 / 5 |
| 12 | 4,096 | 26.3 | 28 | 8 / 7 / 6 / 5 |

Ten bits halves the publication budget for at most one extra difference
in these examples. Twelve gives up another unrestricted choice. Three per
week is a scenario, not a measurement: at one per day, 11 bits lasts 5.6
years. Track actual publications, warn at 75% usage and never wrap. Keep
the underlying registry independent of the on-radio width.

## Canonical selection and ranking

Freeze a dense ordered list of independent choices for each distribution.
Exclude retired choices, internal providers and automatic components. Keep
superseded mods while they remain independently selectable. For example,
excluding retired Manual SWR Plot and internal Key Bus from the first 22
v1 positions leaves 20 choices. Neither v1 bit numbers nor positions in
today's catalog define the order of a historical v2 list.

Stock is always empty. Omit absent presets from the search. For each
available base, take the symmetric difference with the requested
set. An item already in the base is a removal; any other item is an addition.
Number sets by size, then in colexicographic order. For sorted zero-based
positions `d[1] < ... < d[k]` among N choices:

```text
rank = sum(C(N,i), i=0..k-1) + sum(C(d[j],j), j=1..k)
```

For five choices, the first ranks are empty, A, B, C, D, E, AB, AC, BC,
AD. No count field is necessary. Choose the encodable base with the fewest
differences, breaking ties by base number. Allow any rank below `2^29`,
even in the last partially covered size. To decode, subtract whole size
classes until the remainder is less than `C(N,k)`. Reject if no such k
exists. For j from k down to 1 take the largest position p below the
previous position (initially N) with `C(p,j) <= remainder`. Subtract
`C(p,j)`, treating it as zero when p < j. Toggle those positions in the
base. Require the result to be legal and re-encode to the same normalized
word. If no base fits during encoding, stop before preparing images.

The guaranteed radius is the largest k with `sum(C(N,i), i=0..k) <= 2^bits`.
The unchecked alternative uses one format bit and no check character.

| Choices | Checked (29 bits) | Unchecked (35 bits) |
| ---: | ---: | ---: |
| 20 | All | All |
| 29 | All | All |
| 30 | 14 | All |
| 35 | 10 | All |
| 40 | 9 | 13 |
| 50 | 7 | 10 |
| 64 | 6 | 9 |
| 100 | 5 | 7 |
| 128 | 5 | 6 |
| 256 | 4 | 5 |
| 512 | 3 | 4 |
| 1,000 | 3 | 3 |

The guarantee applies around each base, not to the total number of installed
mods. At 61 choices every seven-change recipe fits; at 62 some may no longer
fit. Keep a regression set of actual recipes and report lost coverage at
publication time. Never drop a choice to squeeze a recipe into a code.

## Distribution publication contract

- Publish an immutable snapshot of selection order, memberships, dependency
  expansion, conflicts, targets, automatic components and patch identities.
  Derive internal providers from the final choices. New links omit them;
  accept old explicit internal IDs only when already required. For example,
  normalize `?mods=key-bus,menu-favorites` to `?mods=menu-favorites`, but
  reject `?mods=key-bus` and `?mods=voltmeter,key-bus`. Preserve old
  v1 bits even when the original selection can no longer be rebuilt.
- Compare normalized firmware inputs and generation rules against the last
  publication. Change the revision once for a batch affecting firmware,
  selectable membership, presets or selection semantics. A docs edit, JSON
  reformat, simulator change or Astro upgrade alone consumes no revision.
  Retain original artifact hashes separately for provenance.
- Check history against the target branch in CI. Reject mutated history,
  skipped, stale or unnecessary numbers and concurrent reuse. Tie relevant
  notes to the first distribution including them. Record the revision and
  snapshot digest alongside the build date in prepared firmware manifests.
  Do not assign a firmware distribution to backup-only or stock exports.
- Decode against that snapshot, not today's choices. An unknown distribution
  needs newer history, not a fallback. Comparing with today's Recommended is
  separate from reproducing an old build, especially with custom uploads.

### Record a firmware distribution

[Distribution 1](../data/firmware-distributions/1.json) freezes the first
published selection and patch identities. It does not issue any v2 codes.
After `mise run setup`, use `mise run firmware-distribution` to compare the
current firmware inputs with the latest snapshot. For an intentional firmware
change, run `mise run firmware-distribution --write` and review the new numbered
JSON alongside the inputs. `--write` only appends; an unchanged firmware digest
does not create a revision, and an existing snapshot is never rewritten. Keep
old snapshots byte-for-byte, even if a patch can no longer be downloaded or
rebuilt. JSON reformatting of a source patch does not consume a revision, but
reformatting a published snapshot is still an edit to immutable history.

For an operator-facing firmware change, set `distributionRevision` in its
tracked study [changelog note](../CONTRIBUTING.md#changelog) to the first
published revision including the change. For a pinned upstream change, use a
study note that names what the bundle now ships and links to the upstream
change rather than repeating its release notes. Keep the note's date for v1
comparisons; notes for two publications on the same date can name different
revisions. Leave historical, external and non-firmware notes date-only. The
index rejects an explicit revision that is missing from publication history.

The required **Check** jobs verify the PR test merge against its current
GitHub target and also check pushes to `main` against their previous tip. A
firmware-affecting batch must append exactly the next revision and no other
batch may append one. Locally, update to the latest target first and run
`mise run firmware-distribution --check-base origin/main` to verify a candidate
against it. If another PR has already used your number, update your branch,
discard only your unpublished snapshot, and regenerate it against the new
history. CI rejects concurrent reuse even if Git merged identical snapshots
without a conflict.

A green check against one tip does not guarantee freshness after the target
advances. To enforce freshness at merge time, require the Check jobs and
up-to-date branches (strict checks), or use a merge queue that runs this
publication check against the queued combined tree. The post-push check can
report a bad publication but cannot prevent the merge.

Publication warns from revision 1,536 and stops above 2,048 under the current
v2 wire format. This guard is not a schema limit: the registry stores positive
integer revisions without using the on-radio bit field.

`firmwareSha256` identifies the normalized `firmware` object: ordered independent
choices, exact preset membership, expansion and stacking rules, stock targets,
automatic MAIN patches, build-code format and slot layout, and normalized patch identities. Those
patch identities include writes, expected bytes, base checks, DSP result
constraints, allocations and stack metadata. Provider requirement order matters
because it controls expansion order. Patch prose, labels, version metadata and
JSON formatting don't affect the firmware digest. If preparation semantics
change, update the affected frozen rules in
[`tools/firmware-distribution.ts`](../tools/firmware-distribution.ts) as part of
the same batch; CI compares those rules, not hashes of whole source files.

`provenance` separately records the exact original patch SHA-256, source and
version for each ID. `snapshotSha256` identifies the record including the
revision and those receipts, excluding only the `snapshotSha256` field itself.
Both digests use compact UTF-8 JSON with sorted object keys, preserved array
order and a final newline. Remote community patch pins (`FLASH_891_PATCHES_REF`
and each remote `version`/`sha256` in `site/web/catalog.js`) flow strictly
one-way from `rwjblue/ft-891-patches/data/891flash.toml` and are guarded by
`upstream_patches_sha256` in `data/patches-web.toml` plus cross-repo CI checks.
New or changed remote pins are fetched without redirects and verified against
both raw SHA-256 and JSON `version`; unchanged remote bytes (including
revision-only ref moves) reuse their previously published identity offline
without consuming a distribution revision. WebSerial engine updates
(`data/891flash-web.toml` and `FLASH_891_ENGINE_REF`) are decoupled from
firmware patch pins and do not consume a firmware distribution revision. Patch
bytes are not copied into the registry.

The site build derives the Web Flasher's distribution metadata from the latest
validated snapshot. It stops if history is missing or the current firmware
inputs do not match the snapshot. Before preparing images, the flasher
validates the exact selection and encodes it using that snapshot and the
presence of actual uploaded patches. It never falls back to v1. The
standalone and ZIP firmware manifests record it as `distribution.revision` and
`distribution.snapshotSha256` alongside `buildDate`, source pins and artifact
hashes. The digest identifies the published inputs, not the uploaded custom
patches or the prepared board bytes. Stock and backup-only exports omit it;
older v1 manifests without it remain readable. A v2 receipt must include a
matching registry revision and snapshot digest and record an actual build
date. A shared v2 URL contains the code and optional board labels, not the
manifest digest or the CAT or manifest build date.

## Conformance checks and rollout

Served builds and offline site checks generate a content-keyed registry
module from validated snapshots. For standalone web reader fixtures, run
`mise run firmware-distribution --emit-module` from a set-up checkout, then
`mise exec -- node --test tests/build-code-v2.test.ts`. The
[reference tests](../tests/build-code-v2.test.ts) check the capacity
boundaries, example words, substitutions, swaps and legacy parsing. Run
`mise exec -- node --test tests/firmware-distribution.test.ts` for the offline
publication fixtures, including an advanced target and concurrent revision reuse.

Ship readers before writers. Separate the optional `+SSSS` first. Distinguish
hyphenated v1, nine-digit v1 shorthand and ten-digit v2 before normalizing
separators. Recognize CAT by complete framing, not a `VS` prefix. Verify both
full and truncated CAT lists, manifests, links and the ten- and fifteen-byte
display fields before switching the flasher. Validate the recipe before
fetching patches or preparing images. The arithmetic alone doesn't verify
what a radio displays.
