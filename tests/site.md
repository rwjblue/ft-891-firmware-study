# Check a prepared site

Run from the repo root with the [study tools](../CONTRIBUTING.md#setup). Pages and `sim-web` serve only `site/dist`. Regenerate after a rebase and never build them concurrently: they share generated inputs.

## Site build

With Git and mise installed, `mise install node` provides the tools for the build, `test-site` and Pages (with `cargo`/`rustup` building the pinned Rust WASM core during `mise run setup`). `sim-web` uses the same tools to serve the verified build on loopback. The [website comparison](../CONTRIBUTING.md#node-tooling-comparison) needs no Python. The full study checks still do.

```sh
# Provision once per lockfile (network required).
mise run setup
mise run test-site                         # offline, including TypeScript checks
mise run build-site --force                # full, including public downloads
mise run sim-web --port 8893              # rebuild and serve on loopback
```

The [Node build](../site/build.ts) runs the existing producers once. The [stager](../site/stage.ts) uses the [contract’s explicit asset list](../tools/site-contract.ts), not a directory glob. Only approved assets and generated metadata go into `.stage/public`. Astro renders all nine pages into `.stage/output`. Browser assets come from `site/web/`. The build also publishes `build_wasm.sh` from `sim/wasm/` at its existing URL. Only Astro provides HTML. The comparison rejects collisions, links, missing or extra files and changed asset bytes before moving the output to its destination.

`test-site` without arguments writes only the study index, ignores cached writer bytes and builds `site/.check`, **never** a publishable artifact. `build-site` and `sim-web` cache sparse public notes by revision under `site/.patch-notes/` (Git with `clone --revision`). Initial setup and new pins require network access. Each build verifies the checkout and writer. Pages passes `--published-patches patch-notes` to use its own clean checkout at the bundle pin, not a sibling or the preview cache. `--force` rebuilds WASM and refreshes the writer. `npm run build` at the root runs the same verified build. Only the `site` workspace’s build script runs the intermediate Astro step alone.

**Rollback:** record the last green Pages SHA, deployment URL and complete file hashes. Check the live domain against the landing. On drift, revert the offending change on current main through a reviewed PR and let Pages rebuild a complete artifact. If restoring the pre-Astro producer, revert retirement before reverting the switch. Never swap individual assets, reset main or clear browser data.

### Page sources

The [Node build](../site/build.ts) writes [guide articles](../tools/build-web-guides.ts) and [per-page module graphs](../tools/sync-web-modules.ts) **outside** the public tree. CI compares the staged JSON and emitted HTML against [independent references](site-input-reference.ts) derived from the current Markdown and module bytes.

The comparison checks each page’s expected imports with `es-module-lexer` rather than Acorn. It uses `satteri` rather than `markdown-it` for guides. A [small rendering fixture](site-input-reference.test.ts) pins the original link, escaping, heading and table behavior without freezing the articles themselves.

The [shared layout](../site/src/layouts/SiteLayout.astro) has a compact guide variant and full navigation. See [Overview](../site/src/pages/index.astro) for route-local metadata and the scripts slot. Keep the import map before the unbundled entry; don't import browser controllers into Astro.

Each route has one source in [site/src/pages](../site/src/pages/). Edit guide Markdown in `docs/`, not generated HTML.

The `css-what` override in the root [package.json](../package.json) keeps Astro’s build-time SVG optimizer on the [patched parser](https://github.com/advisories/GHSA-4x64-245j-54h4). Recheck it when upgrading Astro/SVGO.

## Offline checks

`mise run check`, `mise run test` and `mise run test-node` build `site/.check` before their HTML readers run. For direct invocations (Python discovery, Node's test runner or `site/web/test_wasm.mjs`), run `mise run test-site` first. The [Node tools](../tools/README.md) use the same root install. No writer, sibling checkout or stock files are needed.

With `--root`, `mise run test-site --root site/.check` only inspects an existing tree. The [contract](../tools/site-contract.ts) checks exact inventory, metadata, controls, IDs, links, theme order and module URLs. It regenerates guide articles from Markdown, rescans the candidate's modules, compares assets by SHA-256 and recomputes the index by field. [Negative tests](site-contract.test.ts) mutate a temporary copy, not the served files.

## Full asset comparison

Use a disposable sparse checkout of **public notes only**, outside the study, at the revision in [the bundle pin](../data/patches-web.toml). Never switch an active patches checkout. These steps require network access, not secrets or firmware.

```sh
notes=$(mktemp -d)
rev=$(mise run build-changelog-index --published-revision)
git clone --depth=1 --filter=blob:none --no-checkout --revision="$rev" https://github.com/rwjblue/ft-891-patches.git "$notes"
git -C "$notes" sparse-checkout set --no-cone '/changelog/' '/data/891flash.toml'
git -C "$notes" checkout --detach "$rev"
mise run build-site --force --published-patches "$notes"
mise run test-site --root site/dist --published-patches "$notes" --manifest
```

`--manifest` prints the copied-file digests in path order. The full pass requires both source revisions, verified writer metadata and all pinned files. Keep the notes checkout until both checks finish. Neither the source checkout nor the digest listing goes in the artifact.

## Browser pass

Serve the verified `site/dist` snapshot with `node tools/preview-site.ts --port 0` (uses HTTP/1.1 keep-alive and avoids Python `http.server`'s 5-connection `listen()` backlog dropping concurrent ES module requests on pages like `presets.html`). Use the printed port below. Do not use the public site, a saved browser profile, hardware, firmware or personal data.

```sh
base=http://127.0.0.1:PORT
session=$(agent-browser session id --scope worktree --prefix "site-$$")
ab() { agent-browser --session "$session" "$@"; }
init=$(mktemp)
# Block the real chooser even if a fixture fails to install its fake peer.
printf '%s\n' 'Object.defineProperty(navigator, "serial", {configurable:true, value:Object.assign(new EventTarget(), {requestPort(){throw Error("Unexpected port request")}})});' > "$init"
ab --init-script "$init" open "$base/flash.html"
ab eval --stdin < tests/site_browser.js
ab eval --stdin < tests/build_code_browser.js
ab open "$base/features.html"
ab eval --stdin < tests/mods_browser.js
ab open "$base/features.html"
ab eval --stdin < tests/superseded_browser.js
ab open "$base/decoder.html"
ab eval --stdin < tests/decoder_browser.js
ab open "$base/presets.html"
ab eval --stdin < tests/presets_browser.js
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
ab open "$base/presets.html"
ab eval --stdin < tests/presets_browser.js
ab errors
ab console
ab close
rm "$init"
```

The [layout fixture](presets_browser.js) exercises all sets at each width.
It creates synthetic backups in memory only. Check that selection, cancelled
and overlapping reads, editing and exporting never send a request or touch
storage. Never load an actual backup.
Run it both with the chooser blocked (it installs simulated Web Streams)
and with Web Serial absent. Check that the panel and keyboard lead to the
same grid cells, that typing narrows the list and Escape cancels the picker.
The simulated peer checks a full ten-shortcut export and one confirmed
write, conflict handling, cancellation, unfamiliar assignments, denied and
interrupted writes, MODS discovery and disconnects during browsing.
Menu settings must remain searchable without Web Serial. On stock and modified
peers, a verified **Read setting** sends only the explicit query after the
receive checks. Searching, opening the page, connecting and disconnecting
must not issue a menu query. Check that a wrong reply never displays a value
and that disconnect clears previously read values. The v2 CAT session
shows a Menu-only before/after diff for changed values and explicitly leaves
buttons alone in mixed files. Confirm that editing or disconnect invalidates
review, that only explicitly confirmed changes send Sets, that matching rows
are skipped, and that read-back is independent of the Set. The Node transport
tests also inject conflicts, late and malformed replies, missing power-variant
information, timeouts and disconnects on the same Web Serial path.
Run the browser fixture in both light and dark modes for each API state.

The [route fixture](site_browser.js) checks layout at 1280, 390 and 320 px, compares requests to the document’s entry and import map, and tests local catalog reads against the index and served patches. MIME probes use HEAD, separately from the page’s own requests. Check the explicit nine- and ten-mod links independently from the Recommended button and the historical Simulator preset. `0CC-000QW3` includes Live Power MULTI, not Fine Quick Dial.

The decoder and flasher fixtures exercise v1 compatibility, current and
historical v2 codes, full and truncated CAT replies, and local manifests.
The Flash fixture prepares synthetic MAIN in memory and captures the binary,
manifest and ZIP without saving any downloads. Check that the writer uses the
current v2 distribution, stops before preparing on stale inputs, and keeps
the actual date only in the export and CAT reply, not the shared URL. The
simulator fixture rejects raw code links even with a named selection.

For a warm-cache comparison, use **one** disposable origin for both generations. Serve two verified roots in turn (never overwrite the real inputs). Cache JS for ten minutes, navigate to fresh Flash markup without clearing the cache, and check the actual `catalog.js` query and bundled `?sha256=` requests. Exercise the loaded catalog’s `fetchCatalogPatchEntry` on a changed local patch, no stock files. Only matching responses should pass. In a test server, return the previous bytes to a new document, the new bytes to a stale document, then a corrupt response. Each must stop with a digest error and idle-reload guidance. Never clear backups.

Stop the loopback server when done. Expect no unexpected requests, console errors or port prompts. Check `/` and `/index.html`, reload edited links, navigate Back/Forward, and inspect the recovery fragments with JS disabled. Compare before/after at 1280, 390 and 320 px (e.g. `ab set viewport 390 850`), both `ab set media dark` and `ab set media light reduced-motion`. Check first paint with a saved preference, keyboard focus, Space/Enter on the theme button without PTT, the Mods dialog and the independent LCD palette. Capture screenshots outside the checkout on a clean profile only.
