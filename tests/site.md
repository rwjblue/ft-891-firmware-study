# Check a prepared site

Run from the repo root with the [study tools](../CONTRIBUTING.md#setup). Pages and `sim-web` serve only `site/dist`. Keep `sim/web` ready for rollback. Use the same checkout, revision and inputs for both builds. Regenerate after a rebase and never build them concurrently: they share generated inputs.

## Site build

```sh
# Provision once per lockfile (network required). Not part of mise run check.
mise exec -- npm --prefix site ci --ignore-scripts --no-audit --no-fund
mise run test-site                         # offline, including TypeScript checks
mise run build-site --force                # full, including public downloads
mise run sim-web --port 8893              # rebuild and serve on loopback
```

The [Node build](../site/build.ts) runs the existing producers once. The [stager](../site/stage.ts) uses the checked legacy manifest, not a directory glob. Only approved assets and generated metadata go into `.stage/public`. Astro renders all eight pages into `.stage/output`. No HTML is copied from `sim/web`. The comparison rejects collisions, links, missing or extra files and changed asset bytes before moving the output to its destination.

`test-site` without arguments writes only the study index, ignores cached writer bytes and builds `site/.check`, **never** a publishable artifact. `build-site` and `sim-web` cache sparse public notes by revision under `site/.patch-notes/` (Git with `clone --revision`). Initial setup and new pins require network access. Each build verifies the checkout and writer. Pages passes `--published-patches patch-notes` to use its own clean checkout at the bundle pin, not a sibling or the preview cache. `--force` rebuilds WASM and refreshes the writer. A bare npm build is only the intermediate Astro step.

**Rollback:** record the last green Pages SHA, deployment URL and complete file hashes before switching. Compare both roots below and check the live domain against the landing. On drift, revert the whole switch on current main through a reviewed PR. Let Pages build and deploy the complete legacy tree with the matching pins. Verify again. Never swap individual assets, reset main or clear browser data.

### Page sources

The [Bun preparation step](../site/prepare.mjs) writes guide fragments and per-page script data **outside** the public tree. It runs the same escaped Markdown renderer and module scanner as the original site. The [shared layout](../site/src/layouts/SiteLayout.astro) has a compact guide variant and full navigation. See [Overview](../site/src/pages/index.astro) for route-local metadata and the scripts slot. Keep the import map before the unbundled entry; don't import browser controllers into Astro.

Until the rollback window closes, update both the route in `site/src/pages/` and the corresponding legacy page. Edit guide Markdown in `docs/`, not generated HTML.

The `css-what` override in [package.json](../site/package.json) keeps Astro’s build-time SVG optimizer on the [patched parser](https://github.com/advisories/GHSA-4x64-245j-54h4). Recheck it when upgrading Astro/SVGO.

## Offline legacy checks

With `--root`, `test-site` only reads a prepared tree. It doesn't rebuild it, install dependencies, fetch assets or open a browser.

```sh
mise run build-wasm
mise run build-web-guides
mise run build-changelog-index --study-only
mise run test-site --root sim/web
mise run check
```

`check` includes [negative tests](test_site_contract.py) in a temporary copy. No writer, sibling checkout or stock files are required. The offline runner ignores the known writer cache only in `sim/web`; a separate offline output must not contain a writer. The [contract](site_contract.py) checks the flat routes, IDs, controls, links, entry and import-map URLs. It compares parsed markup with this checkout’s HTML and freshly rendered guides, copied files by SHA-256 and the index by field. It reruns [the module scanner](../tools/sync_web_modules.mjs) on the candidate’s bytes, not a list of old cache keys. `mise run sync-web-modules --check` independently checks the source pages without rewriting them.

## Full asset comparison

Use a disposable sparse checkout of **public notes only**, outside the study, at the revision in [the bundle pin](../data/patches-web.toml). Never switch an active patches checkout. These steps require network access, not secrets or firmware.

```sh
notes=$(mktemp -d)
rev=$(mise exec -- python -c 'from tools.build_changelog_index import published_revision; print(published_revision())')
git clone --depth=1 --filter=blob:none --no-checkout --revision="$rev" https://github.com/rwjblue/ft-891-patches.git "$notes"
git -C "$notes" sparse-checkout set --no-cone '/CHANGELOG.md' '/changelog/'
git -C "$notes" checkout --detach "$rev"
mise run build-wasm --force
mise run build-web-guides
mise run fetch-web-flasher --force
mise run build-changelog-index --published-patches "$notes"
mise run test-site --root sim/web --published-patches "$notes"
```

To compare the two builds with the same inputs:

```sh
mise run build-site --published-patches "$notes"
manifests=$(mktemp -d)
for root in sim/web site/dist; do
  mise run test-site --root "$root" --published-patches "$notes" --manifest > "$manifests/${root##*/}.sha256"
done
diff -u "$manifests/web.sha256" "$manifests/dist.sha256"
```

`--manifest` prints the copied-file digests in path order. The full pass requires both source revisions, verified writer metadata and all pinned files. Keep the notes checkout until both checks finish. Neither the source checkout nor the digest listing goes in the artifact.

## Browser pass

Serve the full tree with `python3 -m http.server 0 --bind 127.0.0.1 --directory site/dist`. Use the printed port below. For comparison, serve `sim/web` on a different port with a fresh session. Do not use the public site, a saved browser profile, hardware, firmware or personal data.

```sh
base=http://127.0.0.1:PORT
session=$(agent-browser session id --scope worktree --prefix "site-$$")
ab() { agent-browser --session "$session" "$@"; }
init=$(mktemp)
# Block the real chooser even if a fixture fails to install its fake peer.
printf '%s\n' 'Object.defineProperty(navigator, "serial", {configurable:true, value:Object.assign(new EventTarget(), {requestPort(){throw Error("Unexpected port request")}})});' > "$init"
ab --init-script "$init" open "$base/flash.html"
ab eval --stdin < tests/site_browser.js
ab open "$base/mods.html"
ab eval --stdin < tests/mods_browser.js
ab open "$base/mods.html"
ab eval --stdin < tests/superseded_browser.js
ab open "$base/decoder.html"
ab eval --stdin < tests/decoder_browser.js
ab open "$base/flash.html"
ab eval --stdin < tests/cat_choice_browser.js
ab open "$base/flash.html"
ab eval --stdin < tests/panel_map_browser.js
ab errors
ab console
ab close

# Check progressive enhancement with the API absent, including in child frames.
printf '%s\n' 'delete Navigator.prototype.serial;' > "$init"
ab --init-script "$init" open "$base/flash.html"
ab set media dark reduced-motion  # exercise the paused Overview walkthrough
ab eval '"serial" in navigator'  # must be false
ab eval --stdin < tests/site_browser.js
ab errors
ab console
ab close
rm "$init"
```

The [route fixture](site_browser.js) checks layout at 1280, 390 and 320 px, compares requests to the document’s entry and import map, and tests local catalog reads against the index and served patches. MIME probes use HEAD, separately from the page’s own requests. Check the explicit nine- and ten-mod links independently from the Recommended button and the historical Simulator preset. `0CC-000QW3` includes Live Power MULTI, not Fine Quick Dial.

For a warm-cache comparison, use **one** disposable origin for both generations. Serve two verified roots in turn (never overwrite the real inputs). Cache JS for ten minutes, navigate to fresh Flash markup without clearing the cache, and check the actual `catalog.js` query and bundled `?sha256=` requests. Exercise the loaded catalog’s `fetchCatalogPatchEntry` on a changed local patch, no stock files. Only matching responses should pass. In a test server, return the previous bytes to a new document, the new bytes to a stale document, then a corrupt response. Each must stop with a digest error and idle-reload guidance. Never clear backups.

Stop the loopback server when done. Expect no unexpected requests, console errors or port prompts. Check `/` and `/index.html`, reload edited links, navigate Back/Forward, and inspect the recovery fragments with JS disabled. Compare before/after at 1280, 390 and 320 px (e.g. `ab set viewport 390 850`), both `ab set media dark` and `ab set media light reduced-motion`. Check first paint with a saved preference, keyboard focus, Space/Enter on the theme button without PTT, the Mods dialog and the independent LCD palette. Capture screenshots outside the checkout on a clean profile only.
