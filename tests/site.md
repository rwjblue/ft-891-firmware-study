# Check a prepared site

Run from the repo root with the [study tools](../CONTRIBUTING.md#setup), Bun and Node. `test-site` reads the named document root; it **doesn't** rebuild it, fetch assets or open a browser. Use the same checkout, revision and inputs for the reference and candidate. Regenerate after a rebase. Don't copy over an old output directory.

## Offline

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

Repeat the last command with `--root` pointing at the second build, if any. Use `--manifest` to print the copied-file digests in path order for `diff`. The full pass requires both source revisions, verified writer metadata and all pinned files. Keep the notes checkout until both checks finish. Neither the source checkout nor the digest listing goes in the artifact.

## Browser pass

Serve the full tree with `python3 -m http.server 0 --bind 127.0.0.1 --directory sim/web`. Use the printed port below. For a second build, use a different port and a new session. Don't use the public site, a saved browser profile, hardware, firmware or personal data.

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
