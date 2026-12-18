# Publishing a mod

A patch merge changes the source. Merged updates wait for an explicitly
requested study batch to publish them on [ft891.n1rwj.com](https://ft891.n1rwj.com/).
There is no automatic study PR per patch merge. Keep the tracking issue open
until the deployed site works. A website change is not approval to test on a radio.

## 1. Land the patch first

- Start in [ft-891-patches](https://github.com/rwjblue/ft-891-patches). Read its
  instructions and the [patch workflow](patch-workflow.md). Define the manifest,
  dependencies, registrations and allocations. Test the behavior alone and with
  other subscribers. Include cancellation, stock controls and upgrade behavior.
- Update the version, README, bench card and dated changelog. Give operator notes
  the affected catalog IDs, or the `GRID_PROVIDERS` ID for a shared patch, so the
  [decoder](build-version-spec.md#changelog-inputs) can match them.
  Keep evidence version-specific: simulator results do not qualify a new release
  for hardware, even if an older version passed on a radio.
- Run the repo checks and relevant dual-MCU acceptance. Get the patch PR reviewed
  and merged. Use the merged commit, not the reviewed branch SHA, below. Put the
  [integration declaration](#read-the-routine-integration-advisory) at the end
  of the commit message that lands on patches `main`.

## 2. Decide what ships

- **Selectable radio mod:** add or update the entry in `site/web/catalog.js`. Use
  the [build-code rules](build-version-spec.md) for a new bit and date. Never
  reuse a bit or change an old recipe. Review Recommended separately from the
  historical simulator presets. Test links to Mods, Simulator and Flash.
- **Renamed mod:** keep the original v1 bit and added date. List all former IDs
  in the patch manifest's `aliases`. Update the canonical ID, URL, presets,
  dependencies and guides here before syncing. Sync copies the aliases into
  the catalog; they aren't extra choices. Old named links and changelog tags
  follow the rename. Don't rewrite old notes or distribution snapshots. A
  canonical ID change ships in a new distribution; aliases alone don't.
- **Shared dependency:** declare it in the patch manifest. Bundle and pin internal
  providers in `GRID_PROVIDERS`, not as operator choices. The simulator and builder
  resolve their dependencies once from the selected manifests. Selectable
  requirements such as Key Bus also belong in the catalog selection rules.
- **Simulator inputs:** supply virtual loads and calibration only to the
  simulated hardware. SWR Sweep uses the same manifests in both tools. Check
  it alone and with other grid mods. The grid follows installed registrations,
  not pending Setup changes. Don't ship a separate replay or trace data.

## 3. Update this study

### Inspect publication status

After `mise run setup`, run `mise run publication:status` with authenticated
`gh` access to GitHub. Use `--json` for the versioned, machine-readable report.
This reads canonical GitHub `main`, not the local branch, and does not change
files, refs or PRs. It reports the frozen distribution and coupled patch source
and notes pins, then open distribution PRs in their verified order. Multiple
layers must form one native GitHub stack, with each layer verified against its
immediate base. A standalone PR can target `main` directly.

Each pending PR shows its own earliest age-based date (creation plus 168 hours),
any `publication-hold` label and lower PRs it waits for, including holds below
it. Age alone never authorizes a merge; this report does not check eligibility,
reviews or CI. A study-only distribution can keep the same patch pin. A pin
change without a distribution can also be legitimate, but requires separate
coordination rather than being treated as an ordinary distribution layer.

Outstanding commits are the merged upstream range after the verified pending
tip's pin, or after the published pin when no publication is pending. They
still need integration and publication review; the range is not a shippable
batch. Competing or unverifiable chains and incomplete reads produce blockers,
leave the outstanding range unknown and exit nonzero (still printing JSON with
`--json`). A reported hold or dependency alone does not change the exit code.

### Monitor the nightly publication preview

On canonical study `main`, [Publish routine firmware updates](https://github.com/rwjblue/ft-891-firmware-study/actions/workflows/publication-routine.yml)
now owns the 01:00 `America/New_York` schedule (including daylight saving time).
GitHub can delay or drop scheduled runs. It runs read-only planning with
`github.token` (`contents`, `pull-requests`, `actions`, `checks`, and `statuses`
read) first, and mints short-lived `ft-891-automation` App tokens from the
`ft891-automation` environment only when a routine write is actually needed:

1. **Routine merge:** checks whether the oldest open frozen root on `main` is an
   App-authored routine batch past its 168-hour age cutoff with green canonical
   `Check` CI, a clean trusted Codex review receipt on the exact head, no
   unresolved threads or review requests, no `publication-hold`, and a fresh
   verified merge tree. When eligible, it mints a study-only App token
   (`contents: write`, `pull-requests: read`), claims
   `refs/heads/publication-writer-lock`, and submits one head-guarded
   `merge-async` squash (never GitHub auto-merge or Agent Merge). Held,
   under-age, or non-routine batches are never merged automatically.
2. **Routine preparation:** when no pending merge blocks it, checks whether
   canonical `ft-891-patches` `main` has a consecutive `Study-Integration: none`
   prefix before the NY midnight cutoff that changes normalized firmware inputs.
   When eligible, it mints a study-only App token (`contents: write`,
   `pull-requests: write`), claims `refs/heads/publication-writer-lock`, stages
   the App-signed commit via the Git Database API, and opens (or natively stacks)
   the frozen publication PR.

For manual runs of `Publish routine firmware updates`, `workflow_dispatch`
defaults to `dry-run` (read-only, never mints an App token); select `run` to
execute the same routine merge/prepare path on demand.

The separate read-only [Preview firmware publication](https://github.com/rwjblue/ft-891-firmware-study/actions/workflows/publication-preview.yml)
workflow remains available on `main` via **Actions → Preview firmware
publication → Run workflow** (`preview` default, or `metadata-preflight`). Forks
and other refs do not run either workflow.

The `preview` job runs `mise run publication:merge --dry-run` first, then
`mise run publication:prepare --dry-run` if the merge preview exits zero. A
hold, a batch still waiting on age, no work, or an already queued root can be a
normal result. Prepare reads live GitHub state independently; it does not assume
that a proposed merge happened, and a pending merge is not a verified landing.
A nonzero result fails the job; if merge preview fails, preparation is skipped.

Check the run's summary and job log for both steps, the exact gate or blocker,
and any proposed batch. Investigate failures with the log and
`mise run publication:status`; check the Actions history for missing runs.
A green preview run is not authorization to write and does not replace reviews,
CI or manual/private checks. The preview job uses a read-only GitHub token and
does not claim writer refs, change PRs, sign, publish, or use private inputs.
Both hosted workflows install the upstream build tools from a reviewed commit
pinned in the workflow and use the existing credential-free candidate compiler
path. If upstream changes the locked compiler prerequisites, review and update
that setup pin before expecting hosted runs to rebuild the new inputs.

### Check hosted metadata visibility

For a separate, manual-only report, select `metadata-preflight` instead of
`preview` on canonical `main`. It runs neither preview step and installs no
build tools. It uses only the job's read-only `github.token` to query GitHub
about the merged [changelog pilot #645](https://github.com/rwjblue/ft-891-firmware-study/pull/645)
and its [Check PR run](https://github.com/rwjblue/ft-891-firmware-study/actions/runs/50285746246).
The fixture is not used by the scheduled preview or by publication gates.

Read the job summary or the same report in the job log (`gh run view RUN_ID --log`),
not the check color. `readable` means the expected metadata was visible and
shaped as expected, not that any gate passed.
`absent` means a valid empty result or nullable field; `denied-or-hidden`
means GitHub refused the request or did not expose the target (including
404, which cannot establish why). `incomplete` covers invalid or partial
responses, pagination beyond the one-page limit, or missing expected links.
`request-failed` covers transport or other HTTP failures, including rate
limits. `not-exercised` means the operation was out of scope or its
prerequisite metadata was unavailable. The pilot's REST identity must match
before GraphQL probes run; its landing SHA is checked in the GraphQL merge
state because the pinned REST version omits it. That row distinguishes an
invalid response or envelope, a GraphQL error (allowlisted class and field,
or `unknown`), a node mismatch, and the first failed merge-state check
(fixed field and `missing`, `null`, `type` or `value`). The reason does not
change the result or any gate. The report does not print raw responses or
use an App token.

The pilot reused its branch, was not a native stack member, had no Codex
receipt and contained no distribution changes. Empty reviews or stack
membership are not failures. The probe cannot establish visibility of a
populated native stack or a real review receipt, eligibility of an open
firmware PR (including a live test merge and routine evidence), or whether
queueing, async merge, or any write would work. Do not use it to authorize
publication or to relax any guard.

### Coordinate publication writers

For operator-driven publication, use the `publication:prepare`,
`publication:merge`, and `publication:collapse` Mise tasks, not the Node scripts
as a library or direct GitHub writes. The tasks keep the local Linux/macOS lock at
`$XDG_STATE_HOME/ft891-publication/writer.lock` (default
`~/.local/state/ft891-publication/writer.lock`). Do not delete that file. Status
and `--dry-run` do not claim or change any remote ref.

Each write invocation also claims `refs/heads/publication-writer-lock` in
canonical `rwjblue/ft-891-firmware-study` before doing work. The claim uses
an atomic create-only push and a unique empty-tree marker commit that records
only the operation and a random identifier. It is not a distribution branch,
tag or release. The holder deletes it by exact commit lease after a safe
no-write outcome or verified completion. The `gh` credentials used for writes
must be able to create and delete this specific branch; repository rules must
allow the unsigned marker without weakening the rules on `main` or batch PRs.
Older checkouts and direct GitHub operations do not honor the claim. Stop using
older writer tasks; coordinate any out-of-band repair with the maintainer.

#### Recover an abandoned writer claim

If a claim is held, wait for the holder. There is no timeout or automatic
stealing. A killed process, uncertain push, incomplete batch write or pending
merge can leave the claim in place. Use `mise run publication:status`, the
writer's logs and the operation-specific recovery steps below. Confirm the
exact refs and PRs (including closed PRs), stack membership and any merge
operation or queue. If a merge may still run, wait for its verified result;
if the state is unclear, leave the claim and coordinate. A lost acquisition
response can leave a claim even though the batch operation did not run.

Only a maintainer coordinating recovery should clear an abandoned claim. First
prove the holder is no longer running and the operation is reconciled. Read
its current SHA and compare it to the exact claim you investigated:

```sh
remote=https://github.com/rwjblue/ft-891-firmware-study.git
ref=refs/heads/publication-writer-lock
git ls-remote --refs "$remote" "$ref"
# Set owner to the full SHA of the reconciled claim, not a new or unknown holder.
git -c 'credential.helper=!gh auth git-credential' push \
  --force-with-lease="$ref:$owner" -- "$remote" ":$ref"
```

If there is no ref, there is nothing to delete. If the lease is rejected or
the deletion is uncertain, inspect again; do not retry with a different SHA.
When safe, preview the relevant task before invoking it again. This claim only
serializes cooperating writers; it does not replace fresh GitHub rechecks.

### Prepare a frozen publication PR

Use `mise run publication:prepare --dry-run` to validate and preview one
publication from canonical `rwjblue/ft-891-patches` `main`. Then run
`mise run publication:prepare` to create it. The write is explicit and does
not merge; the nightly workflow only previews. Use the
[manual batch](#prepare-an-explicitly-requested-batch) for catalog enrollment,
other study integration, or a coordinated pin-only update.

Run `mise run setup` in a trusted study checkout. The patch compiler's locked
H8 and Python tools must already be installed in mise: use `mise -E h8 install`
from a separate, trusted checkout of canonical patches `main`. Preparation
runs the compiler offline with a temporary home/config and no GitHub tokens or
SSH agent. It uses installed tools but never installs them in dry run. For a
write, authenticate `gh` to github.com with study Contents and Pull requests
write access, and configure Git's user identity and commit signing (for
example, SSH signing with a GitHub-registered signing key). Don't give the
compiler secrets or access to private inputs.

- The cutoff is the most recent midnight in `America/New_York`, exclusive,
  even across DST changes. Selection follows canonical `main`'s first-parent
  history and integration committer timestamps, not authored commit or note
  dates. A missed day accumulates into one batch. If the base already includes
  the frozen pin, or the normalized firmware inputs don't change, no PR is
  created and no pin moves. Review reported unbundled patches and integration
  follow-ups even on a no-op. Conflicting chronology and failed validation stop
  preparation instead of silently dropping changes.
- A root targets fresh study `main`. A successor targets the verified tip's
  branch, not `main`. Its base must be a frozen automation layer: preparation
  reconstructs signed, single-commit layers from validated patch pins and
  checks their complete trees before using their contents. Only those exact
  heads are exempt from the competing-publication check. An unrelated
  distribution PR, stale or manually modified layer, or ambiguous ancestry
  blocks preparation. The first PR may stand alone; a successor creates or
  extends the ordered native GitHub stack. Holds do not stop preparation.
- Each PR appends exactly one immutable distribution against its own target.
  It couples the patch source and notes pins, adds a study operator note
  associated with the new revision and links to upstream. Its version table
  and two changelog audiences cover only the predecessor-to-frozen range.
  A dry run uses disposable checkouts, does not sign or write GitHub state,
  and prints the plan and generated copy. A write uses a signed commit and a
  create-only `publication/patches-<frozen-sha>` branch; it never force-updates
  an existing branch.
- Check `mise run publication:status` for the exact age gate and holds.
  Generated copy is not approval. A human still reviews the batch and the
  remaining manual, site, simulator, and private verification steps below.
  Preparation does not deploy, run private fixtures, or authorize hardware use.

#### Read the routine integration advisory

In the local dry run and the hosted preparation log, **Routine integration
advisory** reports the window from the verified published or prepared pin
through the frozen cutoff tip. It runs before the new batch is built, so it
can flag integration work even if the build later reports no firmware change
or fails validation. It does not select a different pin, filter notes, or
waive the existing validation and manual/private checks.

For a reviewed fix that needs no new study docs, guide, simulator, preset,
registry, or private work, preserve this final Git trailer in the squash or
merge commit on patches `main` (with a blank line before the trailer block):

```text
Study-Integration: none
```

Use `Study-Integration: required` when someone needs to do that work. A
missing, repeated, malformed, or non-final trailer means review. The only
omission exception is a change that just updates the existing generated
`CHANGELOG.md` and/or `CHANGELOG.development.md` files. A PR label, body, or a
trailer left only on a branch commit does not count.

`none` is an author declaration for reviewers, not proof of behavior or an
owner attestation. For example, an edit to an existing patch-local C file
with a version bump and a dated note tagged `atas-tune` can be a candidate if
`atas-tune` is already a bundled selectable mod with a study guide. The
advisory checks committed files: a local selectable ID in the predecessor's
distribution, its web patch and guide, existing patch-local C/header/assembly
files, version-only manifest changes, and added or edited notes attributed
to that same canonical ID. Note edits must keep their audience and tags. It
does not compile code, infer behavior or check whether the guide's contents
are still accurate. New mods, shared providers, dependency or action changes,
renames/deletions, shared tooling, alias/retired/unknown tags, broad or
untagged notes, and mixed or otherwise unsupported changes need review.

The candidate prefix ends **before** the first blocker. For example, a
routine fix followed by a new mod and another routine fix yields a prefix of
one, with the new mod and the later fix both waiting. A fix mixed with a new
mod in one integration cannot be split. This is not an instruction to
cherry-pick files or drop notes. To clear a blocker, coordinate any open
frozen PRs and do the actual enrollment or other integration work. Correct
upstream note errors in the source, then use the [manual
batch](#prepare-an-explicitly-requested-batch) at the exact merged pin with
all notes and required checks. Once that batch lands, the advisory starts
from the new verified predecessor. Don't rewrite frozen PRs or use a trailer
to clear missing integration work.

#### Internal routine preparation (not active)

The scheduled [Publish routine firmware updates](https://github.com/rwjblue/ft-891-firmware-study/actions/workflows/publication-routine.yml)
workflow on canonical study `main` passes `selection: "routine"` (with
`branchBackend: "github-app"`) through `tools/publication-routine.ts`. Local
CLI `publication:prepare` remains full-cutoff manual preparation only; no CLI
flag or environment variable activates routine selection locally. A write must
hold the same local lock and pass its remote writer guard; a `dryRun: true`
call makes no writes.

Routine preparation uses the normal exclusive New York midnight cutoff on
canonical patches `main`. From the verified published or prepared pin,
it selects the **longest consecutive routine prefix** of first-parent
integrations before the first blocker, using the advisory's rules against
that predecessor's distribution, bundled assets and guides. It never skips
or splits an integration. It builds and pins exactly the selected endpoint
and renders the full operator and developer note delta for that range.
The preview and PR distinguish the selected pin from the assessed cutoff tip
and identify any waiting suffix within the cutoff. Without an eligible prefix
or a normalized firmware change, it creates no publication PR and moves no
pins. An unprovable window or stale inputs stop the operation.

The signed commit records a versioned `Publication routine` receipt with the
predecessor, assessed cutoff tip and selected endpoint, alongside the frozen
cutoff time and observed patches `main` SHA. Verification recomputes the full
cutoff using both the recorded observation and current canonical history,
then replays eligibility against the signed parent. A shorter or inconsistent
selection cannot be verified; editable PR text is not evidence. Receipts
without that field keep the existing selection rules. The receipt alone does
not change any CLI merge requirements or attest to completion of manual checks.

#### Internal GitHub App backend (not active)

The local CLI still signs with `git -S`; collapse remains manual-only. Neither
setting `GH_TOKEN` nor running `publication-preview.yml` selects App signing.
On canonical study `main`, [Publish routine firmware updates](https://github.com/rwjblue/ft-891-firmware-study/actions/workflows/publication-routine.yml)
uses `branchBackend: "github-app"` via `tools/publication-routine.ts` while
holding the local lock and remote writer claim, passing read-only `github.token`
for upstream `ft-891-patches` reads and a conditional short-lived
`ft-891-automation` installation token (`FT891_PUBLICATION_APP_TOKEN`) for
study repository writes only. The preparation process does not need the App's
private key or a personal signing key. The candidate compiler still receives no
credentials. Do not grant ruleset bypasses or treat a bot signature as review
or approval.

GitHub signs the App commit via the [Git Database API](https://docs.github.com/en/rest/git/commits#create-a-commit)
without custom author, committer or signature fields. The backend sends only
changed, allowlisted staged blobs and checks the generated tree, exact parent,
receipt message, signature and App bot identity before attempting to create the
branch directly at that commit. It never updates an existing branch or falls
back to unsigned commits. Dry runs write no remote objects, refs or PRs.
An interrupted API write can leave unreferenced objects or an uncertain branch;
if the writer retained its claim, reconcile it before retrying. The existing
PR, native stack and human verification checks still apply.

#### Recover an interrupted preparation

GitHub ref, PR and native stack writes are separate. If a write fails or the
response is uncertain, start with `mise run publication:status` and read the
exact branch, PR (including closed PRs) and native stack on GitHub. Do not
rerun blindly, open another PR, force-push, retarget, or move the frozen pin.

- If the signed PR and ordered membership are already correct, rerun when
  GitHub's refs and metadata agree. The same pin is a no-op.
- If only the branch exists, confirm the PR creation did not happen and no
  other operation is using the branch. A maintainer can remove only that
  abandoned ref, verifying its exact SHA before deletion, and then preview
  again. A later cutoff may qualify a different batch; review the new plan.
- If the PR exists but isn't linked, verify the exact head, immediate base,
  signed commit, and the entire predecessor order. A maintainer can complete
  the missing native link using the GitHub Stacks API (create with the root and
  successor, or append only the successor to the verified open stack), then
  inspect the ordered readback. Do not use a link operation that retargets PRs.
- If validation can't prove the chain (including after a server restack), stop
  and coordinate with the publication maintainer. Don't rewrite existing
  frozen snapshots or treat an incomplete status as permission to allocate a
  revision. A signing failure does not write a publication branch or PR; fix
  the signer before running again.

### Merge one eligible frozen batch

From a **trusted study checkout** with the same setup and offline build tools as
preparation, run:

```sh
mise run publication:merge --dry-run
mise run publication:merge
```

The preview verifies eligibility without writing to GitHub. The write command
only submits the first open frozen automation layer, targeting canonical study
`main`. It does not accept a PR number, merge a manually prepared batch, skip a
held root, submit a successor, restack, deploy, or enable automatic merging on a
PR. A `publication-hold` blocks its layer and all successors, not older layers.
Each batch waits 168 hours from its own GitHub creation time, including time
spent waiting behind its predecessor. There is no age bypass.

- Before attesting, check the batch against the publishing guide below: review
  unbundled changes, the operator note and distribution, guides, simulator,
  presets and the action registry as applicable; run the full build/browser
  pass and private local WASM checks. When a batch needs manual integration,
  hold it and coordinate rather than editing the frozen batch in place. Never
  connect a radio or post private inputs, traces or test output.
- The study owner records completion as a submitted **Comment** review on the
  verified head. GitHub does not let authors approve their own PRs. For example,
  after checking PR 123's exact head:

  ```sh
  gh pr review 123 --repo github.com/rwjblue/ft-891-firmware-study --comment --body 'Publication manual verification complete.'
  ```

  Use the actual publication PR number. A label, PR body, issue comment or
  ordinary approval is not evidence. The command also needs a clean Codex
  review receipt and green applicable CI, with no unresolved review threads or
  changes requested. Request `@codex review` if the clean receipt is missing.
- The command independently rebuilds the frozen delta on live `main` without
  executing PR code, checks the GitHub test merge, and verifies the target and
  gates again before submitting. A base advance that leaves the generated
  delta intact need not be rebased. Evidence from a mechanical GitHub rewrite
  can carry forward only within the same PR, with the original signed receipt,
  identical base tree and byte-identical changed paths and modes. CI must pass
  on the current head. If the complete live base tree differs from the reviewed
  base, use current-head review and attestation; if the batch content changes,
  stop and coordinate a new batch rather than borrowing the old PR's age.

No publication, a hold, and time still remaining are normal no-write results.
An overdue blocker tells you what must be resolved before running again. An
async acceptance or merge-queue entry is **pending**, not a verified landing.
Inspect the PR and any reported GitHub operation before retrying a pending,
failed, or uncertain submission; the command never retries an ambiguous write.
After a verified squash it reports whether GitHub retargeted the next layer.
If retargeting is still pending, inspect `mise run publication:status` and do
not manually retarget or restack it as part of this command.

#### Internal routine merge policy (not active)

On canonical study `main`, [Publish routine firmware updates](https://github.com/rwjblue/ft-891-firmware-study/actions/workflows/publication-routine.yml)
passes `policy: "routine"` to `mergePublication` via `tools/publication-routine.ts`.
A write holds the local lock and remote publication writer guard; `dryRun: true`
only reads. Local `publication:merge` and manual `publication-preview.yml`
still require the owner Comment review. Collapse is manual-only and cannot use
this policy or supply its age waiver to it.

- Only the first open root on live `main` can qualify, and only when the
  `ft-891-automation[bot]` account opened the PR and the unchanged original
  head has the expected GitHub-verified App commit and versioned routine
  receipt. The command rejects legacy/manual/collapse batches, rewritten
  heads, and ambiguous or changed evidence. It replays the routine selection
  against canonical patches history and the signed predecessor, checks that
  it still qualifies on live study `main`, and independently rebuilds the exact
  frozen delta and fresh test-merge tree without executing PR code.
- A verified routine batch can proceed **without** the owner completion
  comment. This is a separate policy decision, not a claim that an owner
  reviewed the batch or that manual/private checks were run. The integration
  declaration alone cannot qualify a change. Held, nonroutine, or ambiguous
  work stays pending; there is no fallback merge. Use the manual publication
  process for work that needs guide, simulator, registry, or other manual or
  private integration. The routine path does not use local private inputs,
  deploy, approve a hardware test, or post any review or attestation.
- The root still waits 168 hours from its own PR creation and needs a trusted
  clean Codex receipt on its exact current head, no outstanding review
  requests or changes requested, and no unresolved threads. The command also
  requires the canonical **Check** workflow's `pull_request` run, not a
  dispatch or identically named check. It ties the latest attempt and linked
  Actions check suite and jobs to the canonical repository, exact current head
  SHA and branch, and a run created no earlier than the PR. If GitHub
  explicitly reports no PR association, the branch must still identify one
  unique PR; missing or conflicting evidence blocks. All expected jobs must
  pass, including the Linux distribution check step and the Native & WASM or
  DSP lanes required by canonical changed-path scope. The aggregate simulator
  check alone is not proof those lanes ran. This is head-bound CI, not direct
  proof that Actions tested the current base; fresh reconstruction and the
  live GitHub test-merge check remain separate requirements.
- The same branch rules, merge queue, final rechecks, write guard and recovery
  apply. No bypass, resubmission after an uncertain write, or automatic stack
  retargeting is added. The caller must be able to read Actions runs/jobs,
  Checks, PRs/reviews and their GraphQL state, commits/refs, stacks, and branch
  rules, as well as the canonical public sources. Future scheduler and token
  work must verify those reads and the existing head-guarded merge, queue and
  writer-branch permissions under the intended installation token, without
  granting bypasses. This policy installs or configures nothing.

### Collapse a frozen publication stack

From the same trusted checkout and offline build setup used for preparation:

```sh
mise run publication:collapse --dry-run
mise run publication:collapse
```

This is for explicit human use, not a scheduled job. It holds the shared
writer claim through replacement, closure of the originals and any explicitly
requested `--auto-merge` wait and submission.

- Collapse verifies all open layers of one native frozen automation stack and
  rebuilds one distribution on live study `main` through the **top PR's frozen
  patch pin**, not the latest patches `main`. The replacement contains the next
  immutable snapshot, coupled source and notes pins, one study operator note and
  the net versions and upstream notes for the whole range. With fewer than two
  layers or no net firmware change, it changes neither PRs nor refs. If a
  routine top stopped before the full cutoff, collapse refuses the stack:
  leave it intact for normal layer-by-layer review and landing. A top that
  reached the full cutoff can still be collapsed, but the combined replacement
  has a manual collapse receipt, not a routine attestation.
- A fresh standalone `publication/patches-<pin>-collapsed` PR targets `main`.
  Keeping the original root would reuse the old PR's age and replace its reviewed
  head inside a native GitHub stack. Instead, collapse confirms the signed
  replacement and its exact head before it cross-links and closes any originals,
  top first. **Do not merge the replacement while any original is open.** The
  command never retargets, restacks, force-pushes or deletes the original refs.
  While the replacement is pending, those refs are only accounted for by its
  signed receipt and exact, closed-unmerged PRs. After landing they follow the
  normal historical-ref checks.
- Holds anywhere, competing distribution or dependent work, unverified edits,
  stale or unexplained refs, and existing merge operations block collapse.
  Preview uses temporary checkouts and never signs or writes GitHub state.
  Neither preview nor collapse runs private checks, deploys or uses a radio.

The default leaves the replacement open with a new 168-hour age gate. Review the
combined diff from scratch, including the publishing steps below. To waive only
this replacement's age, explicitly run `mise run publication:collapse --auto-merge`.
This invokes the same head-guarded merge command's eligibility and submission
logic, not GitHub auto-merge. It still requires green CI, a trusted clean Codex
receipt and the **study owner's submitted, commit-bound manual verification** on
the replacement head. A label, previous PR review or copied PR body does not
count. If evidence is pending, finish the manual checks, request Codex review if
needed, submit the owner Comment review described above, then rerun with
`--auto-merge`. Rerunning does not create another PR or repeat confirmed closures.
With `--auto-merge --wait`, the command polls pending eligibility about once a
minute for up to 20 minutes, printing the PR and any verification still needed.
While it waits, you can complete the checks and submit the owner Comment review
on the exact replacement head. A hold, publication drift, or failed CI stops the
wait. If eligibility times out, no merge was submitted; address the reported
checks or reviews and rerun with `--auto-merge`. After submitting, the command
only briefly observes the accepted GitHub operation. It never retries a merge
submission or schedules a future merge, and pending is not a verified landing.
`--dry-run --auto-merge` only previews, even with `--wait`.

#### Recover an interrupted collapse

Inspect `mise run publication:status` and the reported exact branch, PR heads,
labels and native membership on GitHub before rerunning. Competing roots while
both the replacement and originals are open are intentional but block normal
preparation and merge. Do not work around the blocker by landing one side.

- If GitHub confirms the signed standalone replacement and a matching open
  prefix of originals, rerun `publication:collapse` (preview first) to finish
  closing only that prefix. An acknowledged cross-link is not posted twice.
  If a hold, unexplained closure, altered ref, retarget or `main` advance leaves
  the operation ambiguous, stop and coordinate; don't fix it by force-pushing
  or reopening original PRs. GitHub's PR comment and close endpoints do not
  accept a head lease, so exact readbacks and shared writer exclusion matter.
- If only the dedicated replacement ref exists, stop. A maintainer must confirm
  no replacement PR exists, no other writer is active and all originals are
  untouched. Only then may they remove that **abandoned replacement ref** with
  a Git lease naming the exact signed SHA and preview again. If creation may
  have succeeded, inspect closed PRs too and do not remove the ref blindly.
- If merge submission was pending or uncertain, inspect the reported GitHub
  operation, queue and landing before any retry. Do not reuse the age waiver for
  any other PR. A signing failure precedes publication branch and PR writes.

### Prepare an explicitly requested batch

1. From a clean study branch based on current `origin/main`, run `mise run setup`
   and make sure `gh` can query the study's open PRs. The batch needs network
   access and the public patch compiler's mise H8 environment; it needs no local
   patch clone, vendor firmware or radio. Preview, then explicitly prepare:

   ```sh
   mise run update-web-patches --dry-run
   mise run update-web-patches
   ```

   Each invocation fetches merged `rwjblue/ft-891-patches` main. Use
   `--rev <sha>` on both commands to hold the previewed full SHA (or an
   unambiguous short SHA) or to stop at an earlier merged commit after the
   current pin. It validates the configured bundle, evidence, catalog and
   automatic pins, syncs upstream `891flash` community patch pins
   (`FLASH_891_PATCHES_REF` plus each remote entry's `version` and `sha256`)
   one-way from `ft-891-patches/data/891flash.toml`, updates coupled source/notes
   pins (`bundle_sha256` and `upstream_patches_sha256` in `data/patches-web.toml`),
   and validates the decoder index in temporary checkouts before applying an
   unstaged diff. The WebSerial flasher engine pin (`data/891flash-web.toml` and
   `FLASH_891_ENGINE_REF`) is owned separately by this repo and is never touched
   by patch publication batches. It never stages, commits, pushes,
   opens a PR or deploys. A validation failure leaves the checkout untouched;
   rerunning the same prepared batch leaves it as-is.

   Review changes since the old pin, including both [source and notes](build-version-spec.md#publishing-patch-notes-with-a-bundle).
   New patches are not enrolled automatically. If a note names an unknown ID or
   an intended patch needs integration, prepare and commit the catalog, guide,
   sync-list, site-inventory and independent test changes that apply, then rerun.
   Don't hand-edit generated outputs to work around validation. Never publish
   stock bytes, private traces or image-backed patches.
2. Review or edit the matching file in [data/mods](../data/mods). Run `mise run build-mod-guides`.
   Check the card, dialog, panel gestures, stock/patched LCDs, printable and text
   cheat sheets and downloaded PDF. Look for stale shortcuts in the simulator’s
   inspector, demos, missions, button guide and bench instructions too. If
   featured Recommended behaviors or simulator controls changed, refresh
   `site/web/demo-walkthrough.{mp4,webm}` and `site/web/walkthrough.js` (see
   [Recording the walkthrough video](../CONTRIBUTING.md#recording-the-walkthrough-video)).
3. Add a [site changelog entry](../CONTRIBUTING.md#changelog) when applicable.
   Link to upstream notes instead of duplicating them in the decoder. Review
   Recommended, historical presets and the preset action registry separately;
   the batch does not write notes, guides or presets.
4. Review the [firmware distribution change](build-code-v2.md#record-a-firmware-distribution).
   The batch checks open PRs touching distribution history before appending at
   most one revision, and verifies against fresh study `origin/main`. A query
   failure or competing publication stops allocation. If another PR publishes
   first, coordinate, update from `origin/main`, discard only your unpublished
   generated batch outputs and regenerate. If you edit firmware inputs after
   preparation, follow the distribution contract to regenerate the unpublished
   snapshot and verify with `mise run firmware-distribution --check-base origin/main`.
   Set `distributionRevision` on the applicable study operator note to the
   first revision that ships the change and recheck other open publication PRs
   before landing. Unchanged firmware inputs do not consume a revision.
5. Run `mise run check`, then the [full build and browser pass](../tests/site.md).
   Exercise the real WASM path with private fixtures locally, never on the public
   site. Check menu selection, exits, mixed stacks and absence of unselected tools.
   Prepare images in memory only. Verify the code round trip, unchanged stock boards,
   provider hashes and old code links. Never connect a device for these checks.

### Refresh the preset action registry

When a MODS provider changes its `[[actions]]`, refresh the editor’s
[known IDs](configuration-presets.md#where-the-registry-comes-from) from
all owning manifests. This is **not** a bundle update. To reproduce the
[checked-in projection](../data/configuration/mods-actions.json), set
`PATCHES` to a public `ft-891-patches` clone with the named commit:

```sh
rev=275c3e5ba9ed53307b1936731cde289623945228
archive=$(mktemp -d)
git -C "$PATCHES" archive "$rev" 'patches/*/patch.toml' | tar -C "$archive" -xf -
mise exec -- node tools/preset-actions.ts "$archive" "$rev" > "$archive/actions.json"
cmp "$archive/actions.json" data/configuration/mods-actions.json
```

For a refresh, substitute the new merged revision. Review the diff instead
of expecting `cmp` to match. Keep typed IDs permanent, review label and
assignability changes, and check the operator names and transmit warnings
in `site/web/preset_model.js`. Copy the reviewed JSON into place and update
the revision above and the digest in `tests/preset-model.test.ts`. Run the
checks and browser pass above. Default builds need only committed inputs.

## 4. Confirm deployment

After the study PR lands, verify the Pages run for the merged commit and the
[served index](https://ft891.n1rwj.com/changelog_index.json). Compare its source
revision and file hashes with the reviewed bundle. Open the public Mods dialog,
simulator setup, Flash selection and decoder with representative links. Check
both same-day and older builds. If any part is stale, diagnose it before closing
the tracking issue. Link both PRs and report exactly what was verified.
