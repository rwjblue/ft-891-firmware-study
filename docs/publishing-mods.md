# Publishing a mod

A patch merge changes the source. A separate change to this study publishes it on
[ft891.n1rwj.com](https://ft891.n1rwj.com/). Keep the tracking issue open until
the deployed site works. A website change is not approval to test on a radio.

## 1. Land the patch first

- Start in [ft-891-patches](https://github.com/rwjblue/ft-891-patches). Read its
  instructions and the [patch workflow](patch-workflow.md). Define the manifest,
  dependencies, registrations and allocations. Test the behavior alone and with
  other subscribers. Include cancellation, stock controls and upgrade behavior.
- Update the version, README, bench card and dated changelog. Give operator notes
  the affected catalog IDs so the [decoder](build-version-spec.md) can match them.
  Keep evidence version-specific: simulator results do not qualify a new release
  for hardware, even if an older version passed on a radio.
- Run the repo checks and relevant dual-MCU acceptance. Get the patch PR reviewed
  and merged. Use the merged commit, not the reviewed branch SHA, below.

## 2. Decide what ships

- **Selectable radio mod:** add or update the entry in `site/web/catalog.js`. Use
  the [build-code rules](build-version-spec.md) for a new bit and date. Never
  reuse a bit or change an old recipe. Review Recommended separately from the
  historical simulator presets. Test links to Mods, Simulator and Flash.
- **Shared dependency:** declare it in the patch manifest. Bundle and pin internal
  providers in `GRID_PROVIDERS`, not as operator choices. The simulator and builder
  resolve their dependencies once from the selected manifests. Selectable
  requirements such as Key Bus also belong in the catalog selection rules.
- **Simulator-only tool:** give it no radio build bit or Flash path. For SWEEP,
  [regenerate the fixture](../sim/README.md) at the same revision. It supplies
  the synthetic MAIN session only; the simulator loads the pinned PANEL renderer.
  The dropdown chooses synthetic readings. Check SWEEP alone and with grid mods;
  the MODS grid must follow installed registrations, not pending setup changes.

## 3. Update this study

1. Follow [publishing patch notes with a bundle](build-version-spec.md#publishing-patch-notes-with-a-bundle)
   for the source and notes pins, SHA-256s, evidence, sync and reproducibility check.
   For a new bundled file update the sync list, site inventory and independent test
   expectations. Never publish stock bytes, private traces or image-backed patches.
2. Edit the matching file in [data/mods](../data/mods). Run `mise run build-mod-guides`.
   Check the card, dialog, panel gestures, stock/patched LCDs, printable and text
   cheat sheets and downloaded PDF. Look for stale shortcuts in the simulator’s
   inspector, demos, missions, button guide and bench instructions too. If
   featured Recommended behaviors or simulator controls changed, refresh
   `site/web/demo-walkthrough.{mp4,webm}` and `site/web/walkthrough.js` (see
   [Recording the walkthrough video](../CONTRIBUTING.md#recording-the-walkthrough-video)).
3. Add a [site changelog entry](../CONTRIBUTING.md#changelog). Avoid duplicating
   operator notes already coming from the patches checkout in the decoder.
4. Run `mise run check`, then the [full build and browser pass](../tests/site.md).
   Exercise the real WASM path with private fixtures locally, never on the public
   site. Check menu selection, exits, mixed stacks and absence of unselected tools.
   Prepare images in memory only. Verify the code round trip, unchanged stock boards,
   provider hashes and old code links. Never connect a device for these checks.

## 4. Confirm deployment

After the study PR lands, verify the Pages run for the merged commit and the
[served index](https://ft891.n1rwj.com/changelog_index.json). Compare its source
revision and file hashes with the reviewed bundle. Open the public Mods dialog,
simulator setup, Flash selection and decoder with representative links. Check
both same-day and older builds. If any part is stale, diagnose it before closing
the tracking issue. Link both PRs and report exactly what was verified.
